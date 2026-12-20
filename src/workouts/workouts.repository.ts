import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { CursorPosition } from '../common/cursor.js';
import type { IsoDate } from '../common/dates.js';
import { DRIZZLE, type Db, type Tx } from '../database/database.module.js';
import {
  onOrAfterLocalDay,
  onOrBeforeLocalDay,
} from '../database/local-days.js';
import {
  idempotencyKeys,
  workoutEntries,
  workoutSets,
} from '../database/schema.js';
import type { Unit } from '../units/units.registry.js';
import type { StoredSet, WorkoutEntryView } from './workout-views.js';

export type NewEntry = typeof workoutEntries.$inferInsert;
export type NewSet = typeof workoutSets.$inferInsert;

export type StoredIdempotencyKey = {
  requestHash: string;
  response: { data: WorkoutEntryView[] } | null;
};

export type HistoryPageQuery = {
  userId: string;
  timeZone: string;
  exerciseIds: number[] | null;
  from?: IsoDate;
  to?: IsoDate;
  after: CursorPosition | null;
  limit: number;
};

export type EntryRow = { id: number; exerciseId: number; performedAt: Date };

@Injectable()
export class WorkoutsRepository {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  /**
   * One keyset page of a user's history, newest first. Local days become constant UTC bounds in the
   * user's timezone, and only the predicates in use are added, so the planner can walk the
   * (user_id[, exercise_id], performed_at DESC, id DESC) indexes.
   */
  async historyPage(q: HistoryPageQuery): Promise<EntryRow[]> {
    const e = workoutEntries;
    const conditions: (SQL | undefined)[] = [
      eq(e.userId, q.userId),
      q.exerciseIds ? inArray(e.exerciseId, q.exerciseIds) : undefined,
      q.from ? onOrAfterLocalDay(e.performedAt, q.from, q.timeZone) : undefined,
      q.to ? onOrBeforeLocalDay(e.performedAt, q.to, q.timeZone) : undefined,
      q.after
        ? sql`(${e.performedAt}, ${e.id}) < (${q.after.performedAt.toISOString()}::timestamptz, ${q.after.id}::bigint)`
        : undefined,
    ];
    return this.db
      .select({
        id: e.id,
        exerciseId: e.exerciseId,
        performedAt: e.performedAt,
      })
      .from(e)
      .where(and(...conditions))
      .orderBy(desc(e.performedAt), desc(e.id))
      .limit(q.limit);
  }

  /** The sets of the given entries, grouped by entry in set order. */
  async setsForEntries(entryIds: number[]): Promise<Map<number, StoredSet[]>> {
    const bySet = new Map<number, StoredSet[]>(entryIds.map((id) => [id, []]));
    if (entryIds.length === 0) return bySet;
    const rows = await this.db
      .select({
        entryId: workoutSets.entryId,
        setNumber: workoutSets.setNumber,
        reps: workoutSets.reps,
        weight: workoutSets.weight,
        unit: workoutSets.unit,
        weightKg: workoutSets.weightKg,
      })
      .from(workoutSets)
      .where(inArray(workoutSets.entryId, entryIds))
      .orderBy(asc(workoutSets.entryId), asc(workoutSets.setNumber));
    for (const { entryId, ...set } of rows) {
      // Stored units were validated against the registry when logged.
      bySet.get(entryId)!.push({ ...set, unit: set.unit as Unit });
    }
    return bySet;
  }
  /**
   * Claims an idempotency key as the first write of the logging transaction. Returns false when the
   * key exists; a concurrent request holding it makes this wait until that transaction ends.
   */
  async claimIdempotencyKey(
    tx: Tx,
    userId: string,
    key: string,
    requestHash: string,
  ): Promise<boolean> {
    const rows = await tx
      .insert(idempotencyKeys)
      .values({ userId, key, requestHash })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    return rows.length > 0;
  }

  async findIdempotencyKey(
    tx: Tx,
    userId: string,
    key: string,
  ): Promise<StoredIdempotencyKey | null> {
    const [row] = await tx
      .select({
        requestHash: idempotencyKeys.requestHash,
        response: idempotencyKeys.response,
      })
      .from(idempotencyKeys)
      .where(
        and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)),
      );
    return row
      ? {
          requestHash: row.requestHash,
          response: row.response as StoredIdempotencyKey['response'],
        }
      : null;
  }

  async storeIdempotentResponse(
    tx: Tx,
    userId: string,
    key: string,
    response: { data: WorkoutEntryView[] },
  ) {
    await tx
      .update(idempotencyKeys)
      .set({ response })
      .where(
        and(eq(idempotencyKeys.userId, userId), eq(idempotencyKeys.key, key)),
      );
  }

  /** One multi-row insert; ids come back in request order. */
  async insertEntries(tx: Tx, entries: NewEntry[]): Promise<number[]> {
    const rows = await tx
      .insert(workoutEntries)
      .values(entries)
      .returning({ id: workoutEntries.id });
    // Identity values are assigned in VALUES order within one statement.
    return rows.map((r) => r.id).sort((a, b) => a - b);
  }

  /** One multi-row insert for every set of the request. */
  async insertSets(tx: Tx, sets: NewSet[]): Promise<void> {
    await tx.insert(workoutSets).values(sets);
  }
}
