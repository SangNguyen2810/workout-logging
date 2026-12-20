import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { inject } from 'vitest';
import * as schema from '../../src/database/schema.js';
import type { Db } from '../../src/database/database.module.js';

export function databaseUrl(): string {
  return inject('databaseUrl');
}

export function createTestDb(): { db: Db; pool: Pool } {
  const pool = new Pool({ connectionString: databaseUrl() });
  return { db: drizzle(pool, { schema }), pool };
}

export async function resetDb(db: Db): Promise<void> {
  await db.execute(
    sql`TRUNCATE idempotency_keys, workout_sets, workout_entries, exercise_muscle_groups, muscle_groups, exercises, users RESTART IDENTITY CASCADE`,
  );
}

export async function insertUser(
  db: Db,
  id: string,
  timezone?: string,
): Promise<void> {
  await db
    .insert(schema.users)
    .values({ id, ...(timezone ? { timezone } : {}) });
}

/** Postgres SQLSTATE codes the tests assert on. */
export const PG = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  checkViolation: '23514',
} as const;

/** The SQLSTATE of a failed query; Drizzle wraps the driver error in `cause`. */
export async function pgErrorCode(
  promise: PromiseLike<unknown>,
): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    const cause = error instanceof Error && error.cause ? error.cause : error;
    return (cause as { code?: string }).code;
  }
  throw new Error('Expected the query to fail');
}
