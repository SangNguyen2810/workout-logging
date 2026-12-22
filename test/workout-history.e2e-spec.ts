import request from 'supertest';
import { ExerciseCatalogService } from '../src/exercises/exercise-catalog.service.js';
import {
  createTestApp,
  fixedClock,
  server,
  type TestApp,
} from './support/app.js';
import { insertUser, resetDb } from './support/db.js';

type EntryView = {
  id: string;
  performedAt: string;
  date: string;
  exercise: { name: string };
  sets: Array<{
    setNumber: number;
    reps: number;
    weight: number;
    unit: string;
  }>;
};

const set = { reps: 5, weight: 100, unit: 'kg' };

describe('GET /users/:userId/workouts', () => {
  let t: TestApp;
  const http = () => request(server(t.app));

  async function log(
    userId: string,
    entries: Array<{
      performedAt: string;
      exerciseName: string;
      sets?: unknown[];
    }>,
  ) {
    await http()
      .post(`/users/${userId}/workouts`)
      .send({ entries: entries.map((e) => ({ sets: [set], ...e })) })
      .expect(201);
  }
  const get = (
    userId: string,
    query: Record<string, string | number | undefined> = {},
  ) =>
    http()
      .get(`/users/${userId}/workouts`)
      .query(
        Object.fromEntries(
          Object.entries(query).filter(([, v]) => v !== undefined),
        ),
      );
  const names = (body: { data: EntryView[] }) =>
    body.data.map((e) => e.exercise.name);

  beforeAll(async () => {
    t = await createTestApp({ clock: fixedClock('2026-12-17T05:00:00Z') });
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetDb(t.db);
    await t.app.get(ExerciseCatalogService).sync();
    await insertUser(t.db, 'u1', 'Asia/Ho_Chi_Minh');
    await insertUser(t.db, 'u-london', 'Europe/London');
  });

  it('returns newest first with sets, as entered by default and in the requested unit', async () => {
    await log('u1', [
      {
        performedAt: '2026-12-14T01:00:00Z',
        exerciseName: 'Squat',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      },
      {
        performedAt: '2026-12-15T01:00:00Z',
        exerciseName: 'Bench Press',
        sets: [{ reps: 8, weight: 185, unit: 'lb' }],
      },
    ]);

    const asEntered = (await get('u1').expect(200)).body;
    expect(names(asEntered)).toEqual(['Bench Press', 'Squat']);
    expect(asEntered.data[0].sets).toEqual([
      { setNumber: 1, reps: 8, weight: 185, unit: 'lb' },
    ]);
    expect(asEntered.data[1]).toMatchObject({
      performedAt: '2026-12-14T01:00:00.000Z',
      date: '2026-12-14',
    });
    expect(asEntered.pagination).toEqual({
      limit: 20,
      nextCursor: null,
      hasMore: false,
    });
    expect(asEntered.message).toBeNull();

    const inLb = (await get('u1', { unit: 'lb' }).expect(200)).body;
    expect(inLb.data[0].sets[0]).toMatchObject({ weight: 185, unit: 'lb' });
    expect(inLb.data[1].sets[0]).toMatchObject({ weight: 220.46, unit: 'lb' });

    const inKg = (await get('u1', { unit: 'kg' }).expect(200)).body;
    expect(inKg.data[0].sets[0]).toMatchObject({ weight: 83.91, unit: 'kg' });
  });

  it('filters by partial, case-insensitive exercise name', async () => {
    await log('u1', [
      { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'Bench Press' },
      {
        performedAt: '2026-12-15T02:00:00Z',
        exerciseName: 'Incline Bench Press',
      },
      { performedAt: '2026-12-15T03:00:00Z', exerciseName: 'Squat' },
    ]);
    expect(
      names((await get('u1', { exercise: 'BENCH' }).expect(200)).body),
    ).toEqual(['Incline Bench Press', 'Bench Press']);
  });

  it('finds exercises outside the catalog by name', async () => {
    await log('u1', [
      { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'Sled Push' },
    ]);
    expect(
      names((await get('u1', { exercise: 'sled' }).expect(200)).body),
    ).toEqual(['Sled Push']);
  });

  it('treats % and _ in the exercise filter literally', async () => {
    await log('u1', [
      { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'Bench Press' },
    ]);
    for (const exercise of ['%', '_']) {
      const res = await get('u1', { exercise }).expect(200);
      expect(res.body).toMatchObject({
        data: [],
        message: 'No workouts found for the given filters',
      });
    }
  });

  it('matches aliases and normalizes the search text', async () => {
    await log('u1', [
      { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'Bench Press' },
      { performedAt: '2026-12-15T02:00:00Z', exerciseName: 'Leg Press' },
    ]);
    expect(
      names((await get('u1', { exercise: 'flat bench' }).expect(200)).body),
    ).toEqual(['Bench Press']);
    expect(
      names((await get('u1', { exercise: 'bench  press' }).expect(200)).body),
    ).toEqual(['Bench Press']);
  });

  it('filters by muscle group from the catalog', async () => {
    await log('u1', [
      { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'Deadlift' },
      { performedAt: '2026-12-15T02:00:00Z', exerciseName: 'Bench Press' },
      { performedAt: '2026-12-15T03:00:00Z', exerciseName: 'Sled Push' },
    ]);
    expect(
      names((await get('u1', { muscleGroup: 'hamstrings' }).expect(200)).body),
    ).toEqual(['Deadlift']);
  });

  it('combines exercise and muscle group filters', async () => {
    await log('u1', [
      { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'Leg Press' },
      { performedAt: '2026-12-15T02:00:00Z', exerciseName: 'Bench Press' },
    ]);
    expect(
      names(
        (
          await get('u1', { exercise: 'press', muscleGroup: 'quads' }).expect(
            200,
          )
        ).body,
      ),
    ).toEqual(['Leg Press']);
  });

  it('rejects an unknown muscle group', async () => {
    const res = await get('u1', { muscleGroup: 'chst' }).expect(400);
    expect(res.body.details[0]).toMatchObject({ path: 'muscleGroup' });
  });

  it('filters by inclusive local-day range, at the exact local midnights', async () => {
    // Ho Chi Minh is UTC+7: 2026-12-15 local runs from 2026-12-14T17:00Z to 2026-12-15T17:00Z.
    await log('u1', [
      { performedAt: '2026-12-14T16:59:59Z', exerciseName: 'Squat' },
      { performedAt: '2026-12-14T17:00:00Z', exerciseName: 'Bench Press' },
      { performedAt: '2026-12-15T16:59:59Z', exerciseName: 'Deadlift' },
      { performedAt: '2026-12-15T17:00:00Z', exerciseName: 'Plank' },
    ]);
    const res = await get('u1', {
      from: '2026-12-15',
      to: '2026-12-15',
    }).expect(200);
    expect(names(res.body)).toEqual(['Deadlift', 'Bench Press']);
    expect(res.body.data.map((e: EntryView) => e.date)).toEqual([
      '2026-12-15',
      '2026-12-15',
    ]);
  });

  it("uses the user's timezone for day filters", async () => {
    const entry = {
      performedAt: '2026-11-30T18:00:00Z',
      exerciseName: 'Bench Press',
    };
    await log('u1', [entry]);
    await log('u-london', [entry]);
    expect(
      (await get('u1', { from: '2026-12-01' }).expect(200)).body.data,
    ).toHaveLength(1);
    expect(
      (await get('u-london', { from: '2026-12-01' }).expect(200)).body.data,
    ).toHaveLength(0);
    expect(
      (await get('u-london', { to: '2026-11-30' }).expect(200)).body.data,
    ).toHaveLength(1);
  });

  it('orders same-day workouts by when they happened', async () => {
    await log('u1', [
      { performedAt: '2026-12-15T12:00:00Z', exerciseName: 'Squat' },
    ]);
    await log('u1', [
      { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'Bench Press' },
    ]);
    expect(names((await get('u1').expect(200)).body)).toEqual([
      'Squat',
      'Bench Press',
    ]);
  });

  it('follows a timezone change with no data change', async () => {
    await log('u1', [
      { performedAt: '2026-11-30T18:00:00Z', exerciseName: 'Bench Press' },
    ]);
    expect((await get('u1').expect(200)).body.data[0].date).toBe('2026-12-01');
    await http()
      .patch('/users/u1')
      .send({ timezone: 'Europe/London' })
      .expect(200);
    const after = (await get('u1').expect(200)).body;
    expect(after.data[0]).toMatchObject({
      performedAt: '2026-11-30T18:00:00.000Z',
      date: '2026-11-30',
    });
    expect(
      (await get('u1', { from: '2026-12-01' }).expect(200)).body.data,
    ).toHaveLength(0);
  });

  it('returns 404 for an unknown user', async () => {
    const res = await get('ghost').expect(404);
    expect(res.body).toMatchObject({
      error: 'NOT_FOUND',
      message: 'User not found',
    });
  });

  it('walks 45 entries at the same moment in pages of 20 without gaps or repeats', async () => {
    await log(
      'u1',
      Array.from({ length: 45 }, () => ({
        performedAt: '2026-12-15T01:00:00Z',
        exerciseName: 'Bench Press',
      })),
    );
    const ids: string[] = [];
    const pages: Array<{ size: number; hasMore: boolean }> = [];
    let cursor: string | undefined;
    do {
      const res = await get('u1', { limit: 20, cursor }).expect(200);
      ids.push(...res.body.data.map((e: EntryView) => e.id));
      pages.push({
        size: res.body.data.length,
        hasMore: res.body.pagination.hasMore,
      });
      cursor = res.body.pagination.nextCursor ?? undefined;
    } while (cursor);
    expect(pages).toEqual([
      { size: 20, hasMore: true },
      { size: 20, hasMore: true },
      { size: 5, hasMore: false },
    ]);
    expect(ids).toHaveLength(45);
    expect(new Set(ids).size).toBe(45);
    expect(ids.map(Number)).toEqual(ids.map(Number).sort((a, b) => b - a));
  });

  it('keeps filters across pages', async () => {
    await log('u1', [
      ...Array.from({ length: 3 }, (_, i) => ({
        performedAt: `2026-12-1${i}T01:00:00Z`,
        exerciseName: 'Bench Press',
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        performedAt: `2026-12-1${i}T02:00:00Z`,
        exerciseName: 'Squat',
      })),
    ]);
    const first = (await get('u1', { exercise: 'bench', limit: 2 }).expect(200))
      .body;
    const second = (
      await get('u1', {
        exercise: 'bench',
        limit: 2,
        cursor: first.pagination.nextCursor,
      }).expect(200)
    ).body;
    expect([...names(first), ...names(second)]).toEqual(
      Array(3).fill('Bench Press'),
    );
    expect(second.pagination).toMatchObject({
      hasMore: false,
      nextCursor: null,
    });
  });

  it('returns 200 with an empty list and a message when nothing matches', async () => {
    await log('u1', [
      { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'Bench Press' },
    ]);
    const res = await get('u1', {
      from: '2020-01-01',
      to: '2020-01-31',
    }).expect(200);
    expect(res.body).toEqual({
      data: [],
      pagination: { limit: 20, nextCursor: null, hasMore: false },
      message: 'No workouts found for the given filters',
    });
  });

  it('rejects a cursor reused with different filters', async () => {
    await log(
      'u1',
      Array.from({ length: 3 }, () => ({
        performedAt: '2026-12-15T01:00:00Z',
        exerciseName: 'Bench Press',
      })),
    );
    const { nextCursor } = (
      await get('u1', { exercise: 'bench', limit: 1 }).expect(200)
    ).body.pagination;
    const res = await get('u1', {
      exercise: 'squat',
      limit: 1,
      cursor: nextCursor,
    }).expect(400);
    expect(res.body.details[0]).toMatchObject({
      path: 'cursor',
      message: 'cursor does not match the current filters',
    });
    // The unit and page size are not filters, so changing them keeps the cursor valid.
    await get('u1', {
      exercise: 'bench',
      limit: 5,
      unit: 'lb',
      cursor: nextCursor,
    }).expect(200);
  });

  it('rejects a NUL in the exercise filter with 400, not a database error', async () => {
    const res = await get('u1', { exercise: 'bench\u0000' }).expect(400);
    expect(res.body.details).toEqual([
      {
        path: 'exercise',
        code: 'custom',
        message:
          'exercise must not contain control characters or invalid Unicode',
      },
    ]);
  });

  it('reports only the malformed day, not a false range error', async () => {
    const res = await get('u1', { from: 'x', to: '2026-12-01' }).expect(400);
    expect(res.body.details).toEqual([
      {
        path: 'from',
        code: 'custom',
        message: 'from must be a date like 2026-12-17',
      },
    ]);
  });

  it('rejects a tampered cursor', async () => {
    const res = await get('u1', { cursor: 'abc' }).expect(400);
    expect(res.body.details[0].path).toBe('cursor');
  });

  it("never returns another user's entries", async () => {
    await log('u-london', [
      { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'Bench Press' },
    ]);
    const res = await get('u1').expect(200);
    expect(res.body.data).toEqual([]);
  });
});

describe('history right after startup', () => {
  it('accepts a muscle group filter on the first request', async () => {
    const t = await createTestApp();
    try {
      await resetDb(t.db);
      await t.app.get(ExerciseCatalogService).sync();
      await insertUser(t.db, 'u1');
      const fresh = await createTestApp();
      try {
        await request(server(fresh.app))
          .get('/users/u1/workouts?muscleGroup=chest')
          .expect(200);
      } finally {
        await fresh.close();
      }
    } finally {
      await t.close();
    }
  });
});
