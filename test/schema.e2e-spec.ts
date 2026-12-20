import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { Db } from '../src/database/database.module.js';
import {
  exerciseMuscleGroups,
  exercises,
  users,
  workoutEntries,
  workoutSets,
} from '../src/database/schema.js';
import {
  PG,
  createTestDb,
  insertUser,
  pgErrorCode,
  resetDb,
} from './support/db.js';

describe('database schema', () => {
  let db: Db;
  let pool: Pool;

  beforeAll(() => {
    ({ db, pool } = createTestDb());
  });
  afterAll(async () => {
    await pool.end();
  });
  beforeEach(async () => {
    await resetDb(db);
    await insertUser(db, 'u1');
  });

  let exerciseCount = 0;

  async function insertExercise(normalizedName: string) {
    const [row] = await db
      .insert(exercises)
      .values({ name: normalizedName, normalizedName })
      .returning();
    return row;
  }

  async function insertEntry(overrides: { userId?: string } = {}) {
    const exercise = await insertExercise(`lift ${++exerciseCount}`);
    const [entry] = await db
      .insert(workoutEntries)
      .values({
        userId: overrides.userId ?? 'u1',
        exerciseId: exercise.id,
        performedAt: new Date('2026-12-16T23:00:00Z'),
      })
      .returning();
    return entry;
  }

  async function insertSet(overrides: { reps?: number; weight?: number } = {}) {
    const entry = await insertEntry();
    const weight = overrides.weight ?? 100;
    return db.insert(workoutSets).values({
      entryId: entry.id,
      setNumber: 1,
      reps: overrides.reps ?? 10,
      weight,
      unit: 'kg',
      weightKg: weight,
      userId: entry.userId,
      exerciseId: entry.exerciseId,
      performedAt: entry.performedAt,
    });
  }

  it('computes volume and estimated 1RM in the database', async () => {
    await insertSet({ reps: 10, weight: 100 });
    const [row] = await db.select().from(workoutSets);
    expect(row.volumeKg).toBe(1000);
    expect(row.e1rmKg).toBeCloseTo(133.3333, 4);
  });

  it('stores performed_at as an instant and reads it back unchanged', async () => {
    const entry = await insertEntry();
    const [row] = await db
      .select()
      .from(workoutEntries)
      .where(eq(workoutEntries.id, entry.id));
    expect(row.performedAt.toISOString()).toBe('2026-12-16T23:00:00.000Z');
  });

  it('rejects zero reps and negative weight', async () => {
    expect(await pgErrorCode(insertSet({ reps: 0 }))).toBe(PG.checkViolation);
    expect(await pgErrorCode(insertSet({ weight: -1 }))).toBe(
      PG.checkViolation,
    );
  });

  it('allows only one exercise per normalized name', async () => {
    await insertExercise('bench press');
    expect(await pgErrorCode(insertExercise('bench press'))).toBe(
      PG.uniqueViolation,
    );
  });

  it('rejects a link to a muscle group that does not exist', async () => {
    const ex = await insertExercise('bench press');
    expect(
      await pgErrorCode(
        db
          .insert(exerciseMuscleGroups)
          .values({ exerciseId: ex.id, muscleGroupId: 999 }),
      ),
    ).toBe(PG.foreignKeyViolation);
  });

  it('defaults a new user to the Ho Chi Minh timezone', async () => {
    await db.insert(users).values({ id: 'u2' });
    const [u] = await db.select().from(users).where(eq(users.id, 'u2'));
    expect(u.timezone).toBe('Asia/Ho_Chi_Minh');
  });

  it('rejects an entry for a user that does not exist', async () => {
    expect(await pgErrorCode(insertEntry({ userId: 'ghost' }))).toBe(
      PG.foreignKeyViolation,
    );
  });
});
