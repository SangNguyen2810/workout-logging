import request from 'supertest';
import { ExerciseCatalogService } from '../src/exercises/exercise-catalog.service.js';
import {
  createTestApp,
  fixedClock,
  server,
  type TestApp,
} from './support/app.js';
import { insertUser, resetDb } from './support/db.js';

type SetInput = { reps: number; weight: number; unit: 'kg' | 'lb' };

describe('GET /users/:userId/personal-records', () => {
  let t: TestApp;
  const http = () => request(server(t.app));

  async function log(
    userId: string,
    performedAt: string,
    sets: SetInput[],
    exerciseName = 'Bench Press',
  ) {
    await http()
      .post(`/users/${userId}/workouts`)
      .send({ entries: [{ performedAt, exerciseName, sets }] })
      .expect(201);
  }
  const get = (userId: string, query: Record<string, string>) =>
    http().get(`/users/${userId}/personal-records`).query(query);

  beforeAll(async () => {
    // Today is 2026-12-17 in Ho Chi Minh.
    t = await createTestApp({ clock: fixedClock('2026-12-17T05:00:00Z') });
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetDb(t.db);
    await t.app.get(ExerciseCatalogService).sync();
    for (const id of ['u1', 'u2', 'u3', 'u4'])
      await insertUser(t.db, id, 'Asia/Ho_Chi_Minh');
    // u1, Bench Press, each logged at 03:00Z (10:00 local).
    await log('u1', '2026-11-10T03:00:00Z', [
      { reps: 5, weight: 100, unit: 'kg' },
      { reps: 10, weight: 90, unit: 'kg' },
    ]);
    await log('u1', '2026-12-05T03:00:00Z', [
      { reps: 3, weight: 102.5, unit: 'kg' },
      { reps: 12, weight: 100, unit: 'lb' },
    ]);
    await log('u1', '2026-12-12T03:00:00Z', [
      { reps: 3, weight: 102.5, unit: 'kg' },
    ]);
  });

  it('returns all-time PRs with the date each was first achieved', async () => {
    const { body } = await get('u1', { exercise: 'bench press' }).expect(200);
    expect(body.data.exercise).toEqual({
      id: expect.any(String),
      name: 'Bench Press',
    });
    expect(body.data.unit).toBe('kg');
    expect(body.data.allTime.maxWeight).toEqual({
      value: 102.5,
      reps: 3,
      weight: 102.5,
      performedAt: '2026-12-05T03:00:00.000Z',
      date: '2026-12-05',
    });
    expect(body.data.allTime.maxVolume).toMatchObject({
      value: 900,
      reps: 10,
      weight: 90,
      date: '2026-11-10',
    });
    expect(body.data.allTime.bestEstimated1RM).toMatchObject({
      value: 120,
      reps: 10,
      date: '2026-11-10',
    });
    expect(body.message).toBeNull();
  });

  it('compares this month with last month by default', async () => {
    const { body } = await get('u1', { exercise: 'bench press' }).expect(200);
    expect(body.data.current).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-17',
    });
    expect(body.data.previous).toMatchObject({
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(body.data.current.records.maxVolume).toMatchObject({
      value: 544.31,
      reps: 12,
      weight: 45.36,
    });
    expect(body.data.change).toEqual({
      maxWeight: 2.5,
      maxVolume: -355.69,
      bestEstimated1RM: -7.25,
    });
  });

  it("counts a set by its local day in the user's timezone", async () => {
    // 2026-11-30T18:00Z is 2026-12-01 01:00 in Ho Chi Minh.
    await log('u3', '2026-11-30T18:00:00Z', [
      { reps: 1, weight: 110, unit: 'kg' },
    ]);
    const { body } = await get('u3', { exercise: 'bench press' }).expect(200);
    expect(body.data.current.records.maxWeight).toMatchObject({
      weight: 110,
      date: '2026-12-01',
    });
    expect(body.data.previous.records).toBeNull();
    expect(body.data.change).toEqual({
      maxWeight: null,
      maxVolume: null,
      bestEstimated1RM: null,
    });
  });

  it('follows a timezone change', async () => {
    await log('u3', '2026-11-30T18:00:00Z', [
      { reps: 1, weight: 110, unit: 'kg' },
    ]);
    await http()
      .patch('/users/u3')
      .send({ timezone: 'Europe/London' })
      .expect(200);
    const { body } = await get('u3', { exercise: 'bench press' }).expect(200);
    expect(body.data.current.records).toBeNull();
    expect(body.data.previous.records.maxWeight).toMatchObject({
      weight: 110,
      date: '2026-11-30',
    });
  });

  it('returns 404 for an unknown user', async () => {
    const res = await get('ghost', { exercise: 'bench press' }).expect(404);
    expect(res.body.error).toBe('NOT_FOUND');
  });

  it('compares on kg so 100 lb does not beat 60 kg', async () => {
    await log('u2', '2026-12-10T03:00:00Z', [
      { reps: 1, weight: 60, unit: 'kg' },
      { reps: 1, weight: 100, unit: 'lb' },
    ]);
    const { body } = await get('u2', { exercise: 'bench press' }).expect(200);
    expect(body.data.allTime.maxWeight).toMatchObject({
      value: 60,
      weight: 60,
    });
  });

  it('converts every record to lb on request', async () => {
    const { body } = await get('u1', {
      exercise: 'bench press',
      unit: 'lb',
    }).expect(200);
    expect(body.data.unit).toBe('lb');
    expect(body.data.allTime.maxWeight).toMatchObject({
      value: 225.97,
      weight: 225.97,
    });
    expect(body.data.allTime.maxVolume).toMatchObject({
      value: 1984.16,
      weight: 198.42,
    });
    expect(body.data.allTime.bestEstimated1RM).toMatchObject({
      value: 264.55,
    });
    // A set entered in lb is shown exactly as entered.
    expect(body.data.current.records.maxVolume).toMatchObject({
      value: 1200,
      weight: 100,
    });
  });

  it('returns 200 with null records and a message for an exercise never logged', async () => {
    const { body } = await get('u1', { exercise: 'Zercher Squat' }).expect(200);
    expect(body.data.allTime).toEqual({
      maxWeight: null,
      maxVolume: null,
      bestEstimated1RM: null,
    });
    expect(body.message).toBe('No sets logged for this exercise');
  });

  it('counts bodyweight sets as records of 0', async () => {
    await log(
      'u4',
      '2026-12-10T03:00:00Z',
      [{ reps: 15, weight: 0, unit: 'kg' }],
      'Pull-Up',
    );
    const { body } = await get('u4', { exercise: 'pull-up' }).expect(200);
    expect(body.data.allTime).toEqual({
      maxWeight: expect.objectContaining({ value: 0, reps: 15 }),
      maxVolume: expect.objectContaining({ value: 0 }),
      bestEstimated1RM: expect.objectContaining({ value: 0 }),
    });
    expect(body.message).toBeNull();
  });

  it('puts the payload under data', async () => {
    const { body } = await get('u1', { exercise: 'bench press' }).expect(200);
    expect(Object.keys(body).sort()).toEqual(['data', 'message']);
  });

  it('resolves aliases', async () => {
    const byAlias = (
      await get('u1', { exercise: 'barbell bench press' }).expect(200)
    ).body;
    const byName = (await get('u1', { exercise: 'bench press' }).expect(200))
      .body;
    expect(byAlias).toEqual(byName);
  });

  it('supports custom ranges with an explicit comparison', async () => {
    const { body } = await get('u1', {
      exercise: 'bench press',
      from: '2026-12-01',
      to: '2026-12-31',
      compareFrom: '2026-11-01',
      compareTo: '2026-11-30',
    }).expect(200);
    expect(body.data.current).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(body.data.change.maxWeight).toBe(2.5);
  });

  it('has no comparison when only from/to are given', async () => {
    const { body } = await get('u1', {
      exercise: 'bench press',
      from: '2026-11-01',
      to: '2026-11-30',
    }).expect(200);
    expect(body.data.current.records.maxWeight).toMatchObject({
      value: 100,
      date: '2026-11-10',
    });
    expect(body.data).not.toHaveProperty('previous');
    expect(body.data).not.toHaveProperty('change');
  });

  it('rejects a NUL in the exercise with 400, not a database error', async () => {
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

  it('rejects invalid query combinations', async () => {
    const res = await get('u1', {
      exercise: 'bench press',
      from: '2026-12-01',
    }).expect(400);
    expect(res.body.details[0].path).toBe('to');
  });
});
