import { Inject, Injectable } from '@nestjs/common';
import {
  and,
  asc,
  eq,
  inArray,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { DRIZZLE, type Db, type Tx } from '../database/database.module.js';
import {
  exerciseMuscleGroups,
  exercises,
  muscleGroups,
} from '../database/schema.js';
import type { CatalogFile, MuscleGroup } from './catalog-file.js';
import { normalizeExerciseName } from './normalize-name.js';

export type ExerciseRow = {
  id: number;
  name: string;
  normalizedName: string;
  muscleGroups: string[];
};

type Executor = Db | Tx;

// Fixed key for pg_advisory_xact_lock, so instances starting together sync the catalog one at a time.
const CATALOG_LOCK_KEY = 727_002;

/** `%`, `_` and `\` match literally in LIKE patterns. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, '\\$&');
}

@Injectable()
export class ExercisesRepository {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  /** Mirrors the catalog file into the database in one transaction, under an advisory lock. */
  async syncCatalog(file: CatalogFile): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${CATALOG_LOCK_KEY})`);

      const groups = await tx
        .insert(muscleGroups)
        .values(file.muscleGroups)
        .onConflictDoUpdate({
          target: muscleGroups.code,
          set: { name: sql`excluded.name` },
        })
        .returning({ id: muscleGroups.id, code: muscleGroups.code });
      const groupIds = new Map(groups.map((g) => [g.code, g.id]));

      await tx
        .update(exercises)
        .set({ inCatalog: false })
        .where(eq(exercises.inCatalog, true));
      const catalogExercises =
        file.exercises.length === 0
          ? []
          : await tx
              .insert(exercises)
              .values(
                file.exercises.map((e) => ({
                  name: e.name,
                  normalizedName: normalizeExerciseName(e.name),
                  inCatalog: true,
                })),
              )
              .onConflictDoUpdate({
                target: exercises.normalizedName,
                set: { name: sql`excluded.name`, inCatalog: true },
              })
              .returning({
                id: exercises.id,
                normalizedName: exercises.normalizedName,
              });
      const exerciseIds = new Map(
        catalogExercises.map((e) => [e.normalizedName, e.id]),
      );

      await tx.delete(exerciseMuscleGroups);
      const links = file.exercises.flatMap((e) =>
        e.muscleGroups.map((code) => ({
          exerciseId: exerciseIds.get(normalizeExerciseName(e.name))!,
          muscleGroupId: groupIds.get(code)!,
        })),
      );
      if (links.length > 0) await tx.insert(exerciseMuscleGroups).values(links);

      await tx.delete(muscleGroups).where(
        notInArray(
          muscleGroups.code,
          file.muscleGroups.map((g) => g.code),
        ),
      );
    });
  }

  async listMuscleGroups(): Promise<MuscleGroup[]> {
    return this.db
      .select({ code: muscleGroups.code, name: muscleGroups.name })
      .from(muscleGroups)
      .orderBy(asc(muscleGroups.name));
  }

  /** Inserts any exercise not yet stored; an existing row (including one inserted concurrently) wins. */
  async insertMissing(
    tx: Tx,
    rows: { name: string; normalizedName: string }[],
  ): Promise<void> {
    if (rows.length === 0) return;
    await tx
      .insert(exercises)
      .values(rows)
      .onConflictDoNothing({ target: exercises.normalizedName });
  }

  async findByNormalizedNames(
    normalizedNames: string[],
    executor: Executor = this.db,
  ): Promise<ExerciseRow[]> {
    if (normalizedNames.length === 0) return [];
    return this.selectWithGroups(
      executor,
      inArray(exercises.normalizedName, normalizedNames),
    );
  }

  async findByIds(ids: number[]): Promise<ExerciseRow[]> {
    if (ids.length === 0) return [];
    return this.selectWithGroups(this.db, inArray(exercises.id, ids));
  }

  /** Catalog exercises only, ordered by name, optionally restricted to ids. */
  async listCatalog(ids: number[] | null): Promise<ExerciseRow[]> {
    if (ids?.length === 0) return [];
    const where = ids
      ? and(eq(exercises.inCatalog, true), inArray(exercises.id, ids))
      : eq(exercises.inCatalog, true);
    return this.selectWithGroups(this.db, where, true);
  }

  /**
   * Ids of exercises whose normalized name contains `search` (or whose canonical name is in
   * `aliasMatches`), and that belong to `muscleGroup` when given.
   */
  async findIds(filter: {
    search?: string;
    aliasMatches: string[];
    muscleGroup?: string;
  }): Promise<number[]> {
    const conditions: SQL[] = [];
    if (filter.search !== undefined) {
      const byName = sql`${exercises.normalizedName} LIKE ${`%${escapeLike(filter.search)}%`} ESCAPE '\\'`;
      conditions.push(
        filter.aliasMatches.length > 0
          ? or(byName, inArray(exercises.normalizedName, filter.aliasMatches))!
          : byName,
      );
    }
    if (filter.muscleGroup !== undefined) {
      conditions.push(
        inArray(
          exercises.id,
          this.db
            .select({ id: exerciseMuscleGroups.exerciseId })
            .from(exerciseMuscleGroups)
            .innerJoin(
              muscleGroups,
              eq(muscleGroups.id, exerciseMuscleGroups.muscleGroupId),
            )
            .where(eq(muscleGroups.code, filter.muscleGroup)),
        ),
      );
    }
    const rows = await this.db
      .select({ id: exercises.id })
      .from(exercises)
      .where(and(...conditions));
    return rows.map((r) => r.id);
  }

  private selectWithGroups(
    executor: Executor,
    where: SQL | undefined,
    orderByName = false,
  ): Promise<ExerciseRow[]> {
    const query = executor
      .select({
        id: exercises.id,
        name: exercises.name,
        normalizedName: exercises.normalizedName,
        muscleGroups: sql<
          string[]
        >`coalesce(array_agg(${muscleGroups.code} ORDER BY ${muscleGroups.code}) FILTER (WHERE ${muscleGroups.code} IS NOT NULL), '{}')`,
      })
      .from(exercises)
      .leftJoin(
        exerciseMuscleGroups,
        eq(exerciseMuscleGroups.exerciseId, exercises.id),
      )
      .leftJoin(
        muscleGroups,
        eq(muscleGroups.id, exerciseMuscleGroups.muscleGroupId),
      )
      .where(where)
      .groupBy(exercises.id);
    return orderByName ? query.orderBy(asc(exercises.name)) : query;
  }
}
