import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import {
  idempotencyKeys,
  workoutEntries,
  workoutSets,
} from '../database/schema.js';
import type { WorkoutEntryView } from './workout-views.js';

export type NewEntry = typeof workoutEntries.$inferInsert;
export type NewSet = typeof workoutSets.$inferInsert;

export type StoredIdempotencyKey = {
  requestHash: string;
  response: { data: WorkoutEntryView[] } | null;
};

@Injectable()
export class WorkoutsRepository {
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
