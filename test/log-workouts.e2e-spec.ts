import { count, eq } from 'drizzle-orm';
import request from 'supertest';
import {
  exercises,
  idempotencyKeys,
  workoutEntries,
  workoutSets,
} from '../src/database/schema.js';
import { ExerciseCatalogService } from '../src/exercises/exercise-catalog.service.js';
import { WorkoutsRepository } from '../src/workouts/workouts.repository.js';
import {
  createTestApp,
  fixedClock,
  server,
  type TestApp,
} from './support/app.js';
import { insertUser, resetDb } from './support/db.js';

const validEntry = {
  performedAt: '2026-12-15T01:00:00Z',
  exerciseName: 'Bench Press',
  sets: [{ reps: 5, weight: 100, unit: 'kg' }],
};

describe('POST /users/:userId/workouts', () => {
  let t: TestApp;

  const post = (userId: string, body: unknown) =>
    request(server(t.app))
      .post(`/users/${userId}/workouts`)
      .send(body as object);
  const countRows = async (
    table: typeof workoutEntries | typeof workoutSets | typeof idempotencyKeys,
  ) => (await t.db.select({ n: count() }).from(table))[0].n;

  beforeAll(async () => {
    t = await createTestApp({ clock: fixedClock('2026-12-17T05:00:00Z') });
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await resetDb(t.db);
    await t.app.get(ExerciseCatalogService).sync();
    await insertUser(t.db, 'u1', 'Asia/Ho_Chi_Minh');
    await insertUser(t.db, 'u-london', 'Europe/London');
  });

  it('logs several exercises in one request with mixed units', async () => {
    const res = await post('u1', {
      entries: [
        {
          performedAt: '2026-12-15T01:00:00Z',
          exerciseName: 'bench  press',
          sets: [
            { reps: 5, weight: 100, unit: 'kg' },
            { reps: 8, weight: 185, unit: 'lb' },
          ],
        },
        {
          performedAt: '2026-12-15T01:30:00Z',
          exerciseName: 'Deadlift',
          sets: [{ reps: 3, weight: 180, unit: 'kg' }],
        },
      ],
    }).expect(201);

    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0]).toEqual({
      id: expect.stringMatching(/^\d+$/),
      performedAt: '2026-12-15T01:00:00.000Z',
      date: '2026-12-15',
      exercise: {
        id: expect.any(String),
        name: 'Bench Press',
        muscleGroups: ['chest', 'shoulders', 'triceps'],
      },
      sets: [
        { setNumber: 1, reps: 5, weight: 100, unit: 'kg' },
        { setNumber: 2, reps: 8, weight: 185, unit: 'lb' },
      ],
    });
    expect(res.body.data[1].exercise.name).toBe('Deadlift');
    expect(Object.keys(res.body)).toEqual(['data']);

    const [stored] = await t.db
      .select()
      .from(workoutSets)
      .where(eq(workoutSets.setNumber, 2));
    expect(stored.weight).toBe(185);
    expect(stored.unit).toBe('lb');
    expect(stored.weightKg).toBeCloseTo(83.9146, 4);
    expect(stored.userId).toBe('u1');
    expect(stored.performedAt.toISOString()).toBe('2026-12-15T01:00:00.000Z');
  });

  it('keeps entries in request order', async () => {
    const names = ['Squat', 'Bench Press', 'Deadlift', 'Squat'];
    const res = await post('u1', {
      entries: names.map((exerciseName) => ({ ...validEntry, exerciseName })),
    }).expect(201);
    expect(
      res.body.data.map((e: { exercise: { name: string } }) => e.exercise.name),
    ).toEqual(names);
  });

  it("reports the local day in the user's timezone", async () => {
    const entry = { ...validEntry, performedAt: '2026-12-16T23:00:00Z' };
    expect((await post('u1', { entries: [entry] })).body.data[0]).toMatchObject(
      {
        performedAt: '2026-12-16T23:00:00.000Z',
        date: '2026-12-17',
      },
    );
    expect(
      (await post('u-london', { entries: [entry] })).body.data[0].date,
    ).toBe('2026-12-16');
  });

  it('accepts an exercise outside the catalog, with no muscle groups', async () => {
    const res = await post('u1', {
      entries: [{ ...validEntry, exerciseName: 'Sled Push' }],
    }).expect(201);
    expect(res.body.data[0].exercise).toMatchObject({
      name: 'Sled Push',
      muscleGroups: [],
    });
  });

  it('returns 404 for an unknown user and saves nothing', async () => {
    const res = await post('ghost', { entries: [validEntry] }).expect(404);
    expect(res.body).toMatchObject({
      error: 'NOT_FOUND',
      message: 'User not found',
    });
    expect(await countRows(workoutEntries)).toBe(0);
  });

  it('saves nothing when any entry is invalid', async () => {
    const res = await post('u1', {
      entries: [validEntry, { ...validEntry, sets: [] }],
    }).expect(400);
    expect(res.body.details[0].path).toBe('entries[1].sets');
    expect(await countRows(workoutEntries)).toBe(0);
  });

  it('rejects a performedAt more than 5 minutes after now', async () => {
    const res = await post('u1', {
      entries: [{ ...validEntry, performedAt: '2026-12-17T05:06:00Z' }],
    }).expect(400);
    expect(res.body.details[0]).toMatchObject({
      path: 'entries[0].performedAt',
      message: 'performedAt cannot be in the future',
    });
  });

  it('rolls back when the database fails mid-request', async () => {
    vi.spyOn(t.app.get(WorkoutsRepository), 'insertSets').mockRejectedValueOnce(
      new Error('db down'),
    );
    const res = await post('u1', {
      entries: [{ ...validEntry, exerciseName: 'Brand New Lift' }],
    }).expect(500);
    expect(res.body).toMatchObject({
      error: 'INTERNAL_ERROR',
      message: 'Internal server error',
    });
    expect(await countRows(workoutEntries)).toBe(0);
    expect(
      await t.db
        .select()
        .from(exercises)
        .where(eq(exercises.normalizedName, 'brand new lift')),
    ).toHaveLength(0);
  });

  it('keeps every log when the same user logs the same new exercise concurrently', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        post('u1', {
          entries: [{ ...validEntry, exerciseName: 'Brand New Lift' }],
        }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(201));
    expect(await countRows(workoutEntries)).toBe(10);
    expect(
      await t.db
        .select()
        .from(exercises)
        .where(eq(exercises.normalizedName, 'brand new lift')),
    ).toHaveLength(1);
  });

  it('does not deadlock when concurrent requests add the same new exercises in opposite orders', async () => {
    // Without a consistent insert order this failed a few requests in every run with a deadlock (500).
    const statuses: number[] = [];
    for (let round = 0; round < 15; round++) {
      const names = Array.from(
        { length: 6 },
        (_, i) => `New Lift ${round}-${i}`,
      );
      const bodies = [names, [...names].reverse()].map((order) => ({
        entries: order.map((exerciseName) => ({ ...validEntry, exerciseName })),
      }));
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) => post('u1', bodies[i % 2])),
      );
      statuses.push(...results.map((r) => r.status));
    }
    expect(statuses.filter((s) => s !== 201)).toEqual([]);
    expect(await countRows(workoutEntries)).toBe(15 * 8 * 6);
  });

  it('saves a request retried with the same Idempotency-Key once', async () => {
    const first = await post('u1', { entries: [validEntry] })
      .set('Idempotency-Key', 'k1')
      .expect(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    const again = await post('u1', { entries: [validEntry] })
      .set('Idempotency-Key', 'k1')
      .expect(201);
    expect(again.text).toBe(first.text);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(await countRows(workoutEntries)).toBe(1);
  });

  it('treats a retry with reordered keys as the same request', async () => {
    await post('u1', { entries: [validEntry] })
      .set('Idempotency-Key', 'k1')
      .expect(201);
    const reordered = {
      entries: [
        {
          sets: validEntry.sets,
          exerciseName: 'Bench Press',
          performedAt: validEntry.performedAt,
        },
      ],
    };
    const again = await post('u1', reordered)
      .set('Idempotency-Key', 'k1')
      .expect(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
  });

  it('returns 409 when an Idempotency-Key is reused with a different body', async () => {
    await post('u1', { entries: [validEntry] })
      .set('Idempotency-Key', 'k1')
      .expect(201);
    const res = await post('u1', {
      entries: [{ ...validEntry, exerciseName: 'Deadlift' }],
    })
      .set('Idempotency-Key', 'k1')
      .expect(409);
    expect(res.body).toMatchObject({
      error: 'CONFLICT',
      message: 'Idempotency-Key was already used with a different request',
    });
    expect(await countRows(workoutEntries)).toBe(1);
  });

  it('saves once when concurrent requests share an Idempotency-Key', async () => {
    const res = await Promise.all(
      Array.from({ length: 5 }, () =>
        post('u1', { entries: [validEntry] }).set('Idempotency-Key', 'k2'),
      ),
    );
    expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(
      res.filter((r) => r.headers['idempotent-replayed'] === 'true'),
    ).toHaveLength(4);
    expect(
      new Set(
        res.map((r) =>
          JSON.stringify(r.body.data.map((e: { id: string }) => e.id)),
        ),
      ).size,
    ).toBe(1);
    expect(await countRows(workoutEntries)).toBe(1);
  });

  it('scopes Idempotency-Key per user', async () => {
    await post('u1', { entries: [validEntry] })
      .set('Idempotency-Key', 'shared')
      .expect(201);
    const other = await post('u-london', { entries: [validEntry] })
      .set('Idempotency-Key', 'shared')
      .expect(201);
    expect(other.headers['idempotent-replayed']).toBeUndefined();
    expect(await countRows(workoutEntries)).toBe(2);
  });

  it('stores no key when the request fails, so the client can retry with it', async () => {
    vi.spyOn(t.app.get(WorkoutsRepository), 'insertSets').mockRejectedValueOnce(
      new Error('db down'),
    );
    await post('u1', { entries: [validEntry] })
      .set('Idempotency-Key', 'k3')
      .expect(500);
    expect(await countRows(idempotencyKeys)).toBe(0);
    const retry = await post('u1', { entries: [validEntry] })
      .set('Idempotency-Key', 'k3')
      .expect(201);
    expect(retry.headers['idempotent-replayed']).toBeUndefined();
    expect(await countRows(workoutEntries)).toBe(1);
  });

  it('rejects an invalid Idempotency-Key', async () => {
    const res = await post('u1', { entries: [validEntry] })
      .set('Idempotency-Key', 'a b')
      .expect(400);
    expect(res.body.details[0].path).toBe('idempotency-key');
  });

  it('rejects a malformed JSON body with the standard error shape', async () => {
    const res = await request(server(t.app))
      .post('/users/u1/workouts')
      .set('content-type', 'application/json')
      .send('{"entries":')
      .expect(400);
    expect(res.body).toMatchObject({
      error: 'VALIDATION_ERROR',
      message: 'Malformed JSON body',
    });
  });

  it('rejects an invalid userId', async () => {
    const res = await post('bad id!', { entries: [validEntry] }).expect(400);
    expect(res.body.details[0].path).toBe('userId');
  });

  it('rejects a NUL in exerciseName with 400, not a database error', async () => {
    const res = await post('u1', {
      entries: [{ ...validEntry, exerciseName: 'Bench\u0000Press' }],
    }).expect(400);
    expect(res.body.details).toEqual([
      {
        path: 'entries[0].exerciseName',
        code: 'custom',
        message:
          'exerciseName must not contain control characters or invalid Unicode',
      },
    ]);
    expect(await countRows(workoutEntries)).toBe(0);
  });

  it('rejects an exercise name of invisible characters only', async () => {
    const res = await post('u1', {
      entries: [{ ...validEntry, exerciseName: '\u200B\u200B' }],
    }).expect(400);
    expect(res.body.details[0]).toMatchObject({
      path: 'entries[0].exerciseName',
      message: 'exerciseName must not be blank',
    });
  });

  it('rejects a weight with more than 1 decimal', async () => {
    const res = await post('u1', {
      entries: [
        { ...validEntry, sets: [{ reps: 5, weight: 101.25, unit: 'kg' }] },
      ],
    }).expect(400);
    expect(res.body.details[0]).toMatchObject({
      path: 'entries[0].sets[0].weight',
      message: 'weight must have at most 1 decimal place',
    });
  });

  it('rejects a JSON body that is not an object', async () => {
    const res = await post('u1', []).expect(400);
    expect(res.body.details).toEqual([
      {
        path: '',
        code: 'invalid_type',
        message: 'Request body must be a JSON object',
      },
    ]);
  });

  it('rejects a body in another charset with 415', async () => {
    const res = await request(server(t.app))
      .post('/users/u1/workouts')
      .set('content-type', 'application/json; charset=latin1')
      .send(JSON.stringify({ entries: [validEntry] }))
      .expect(415);
    expect(res.body).toMatchObject({
      statusCode: 415,
      error: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'Request body must be UTF-8 encoded',
    });
  });

  it('rejects an unsupported Content-Encoding with 415', async () => {
    const res = await request(server(t.app))
      .post('/users/u1/workouts')
      .set('content-type', 'application/json')
      .set('content-encoding', 'compress')
      .send(JSON.stringify({ entries: [validEntry] }))
      .expect(415);
    expect(res.body).toMatchObject({
      error: 'UNSUPPORTED_MEDIA_TYPE',
      message: 'Content-Encoding must be one of: gzip, deflate, br, identity',
    });
  });

  it('rejects a gzip body that does not decompress, without the zlib message', async () => {
    const res = await request(server(t.app))
      .post('/users/u1/workouts')
      .set('content-type', 'application/json')
      .set('content-encoding', 'gzip')
      .send('not gzip')
      .expect(400);
    expect(res.body).toMatchObject({
      error: 'VALIDATION_ERROR',
      message: 'Request body could not be read',
    });
  });

  it('rejects a body over 1 MB', async () => {
    const res = await post('u1', {
      entries: [],
      pad: 'x'.repeat(1_100_000),
    }).expect(413);
    expect(res.body.error).toBe('PAYLOAD_TOO_LARGE');
  });
});
