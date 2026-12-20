import { Inject, Injectable } from '@nestjs/common';
import {
  cursorFilterKey,
  decodeCursor,
  encodeCursor,
} from '../common/cursor.js';
import { ConflictError } from '../common/errors.js';
import { DRIZZLE, type Db } from '../database/database.module.js';
import { ExerciseCatalogService } from '../exercises/exercise-catalog.service.js';
import { UnitConverter } from '../units/unit-converter.js';
import { UsersService } from '../users/users.service.js';
import { requestHash } from './idempotency.js';
import {
  toEntryView,
  type StoredEntry,
  type WorkoutEntryView,
} from './workout-views.js';
import { WorkoutsRepository } from './workouts.repository.js';
import type { HistoryQuery, LogWorkoutsBody } from './workouts.schemas.js';

export type HistoryPage = {
  data: WorkoutEntryView[];
  pagination: { limit: number; nextCursor: string | null; hasMore: boolean };
  message: string | null;
};

const NO_WORKOUTS = 'No workouts found for the given filters';

@Injectable()
export class WorkoutsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: Db,
    private readonly repository: WorkoutsRepository,
    private readonly users: UsersService,
    private readonly catalog: ExerciseCatalogService,
    private readonly units: UnitConverter,
  ) {}

  /**
   * Logs every entry in one transaction: all or nothing. With an idempotency key, a repeat of the same
   * request replays the stored response and writes nothing; the same key with another body is a conflict.
   */
  async log(
    userId: string,
    body: LogWorkoutsBody,
    idempotencyKey?: string,
  ): Promise<{ data: WorkoutEntryView[]; replayed: boolean }> {
    const user = await this.users.requireUser(userId);

    return this.db.transaction(async (tx) => {
      if (idempotencyKey !== undefined) {
        const hash = requestHash(body);
        const claimed = await this.repository.claimIdempotencyKey(
          tx,
          userId,
          idempotencyKey,
          hash,
        );
        if (!claimed) {
          const existing = await this.repository.findIdempotencyKey(
            tx,
            userId,
            idempotencyKey,
          );
          if (!existing?.response || existing.requestHash !== hash) {
            throw new ConflictError(
              'Idempotency-Key was already used with a different request',
            );
          }
          return { data: existing.response.data, replayed: true };
        }
      }

      const exercises = await this.catalog.resolveOrCreate(
        tx,
        body.entries.map((e) => e.exerciseName),
      );
      const entries = body.entries.map((e) => ({
        ...e,
        exercise: exercises.get(this.catalog.canonicalName(e.exerciseName))!,
      }));

      const ids = await this.repository.insertEntries(
        tx,
        entries.map((e) => ({
          userId,
          exerciseId: e.exercise.id,
          performedAt: e.performedAt,
        })),
      );

      const stored: StoredEntry[] = entries.map((e, i) => ({
        id: ids[i],
        performedAt: e.performedAt,
        exercise: e.exercise,
        sets: e.sets.map((s, j) => ({
          ...s,
          setNumber: j + 1,
          weightKg: this.units.toKg(s.weight, s.unit),
        })),
      }));

      await this.repository.insertSets(
        tx,
        stored.flatMap((entry) =>
          entry.sets.map((s) => ({
            entryId: entry.id,
            setNumber: s.setNumber,
            reps: s.reps,
            weight: s.weight,
            unit: s.unit,
            weightKg: s.weightKg,
            userId,
            exerciseId: entry.exercise.id,
            performedAt: entry.performedAt,
          })),
        ),
      );

      const data = stored.map((entry) =>
        toEntryView(entry, user.timezone, this.units, undefined),
      );
      if (idempotencyKey !== undefined) {
        await this.repository.storeIdempotentResponse(
          tx,
          userId,
          idempotencyKey,
          { data },
        );
      }
      return { data, replayed: false };
    });
  }

  /**
   * A page of history, newest first. Name and muscle group filters resolve to exercise ids first; the
   * cursor is bound to the filters it was made with.
   */
  async history(userId: string, q: HistoryQuery): Promise<HistoryPage> {
    const user = await this.users.requireUser(userId);
    const filterKey = cursorFilterKey({
      exercise: q.exercise,
      muscleGroup: q.muscleGroup,
      from: q.from,
      to: q.to,
    });
    const after = q.cursor ? decodeCursor(q.cursor, filterKey) : null;
    const empty: HistoryPage = {
      data: [],
      pagination: { limit: q.limit, nextCursor: null, hasMore: false },
      message: NO_WORKOUTS,
    };

    const exerciseIds = await this.catalog.findIds({
      search: q.exercise,
      muscleGroup: q.muscleGroup,
    });
    if (exerciseIds?.length === 0) return empty;

    const rows = await this.repository.historyPage({
      userId,
      timeZone: user.timezone,
      exerciseIds,
      from: q.from,
      to: q.to,
      after,
      limit: q.limit + 1,
    });
    if (rows.length === 0) return empty;

    const hasMore = rows.length > q.limit;
    const page = rows.slice(0, q.limit);
    const [sets, exercises] = await Promise.all([
      this.repository.setsForEntries(page.map((r) => r.id)),
      this.catalog.findByIds(page.map((r) => r.exerciseId)),
    ]);
    const data = page.map((row) =>
      toEntryView(
        {
          id: row.id,
          performedAt: row.performedAt,
          exercise: exercises.get(row.exerciseId)!,
          sets: sets.get(row.id)!,
        },
        user.timezone,
        this.units,
        q.unit,
      ),
    );
    const last = page[page.length - 1];
    return {
      data,
      pagination: {
        limit: q.limit,
        nextCursor: hasMore
          ? encodeCursor(
              { performedAt: last.performedAt, id: last.id },
              filterKey,
            )
          : null,
        hasMore,
      },
      message: null,
    };
  }
}
