import request from 'supertest';
import { createTestApp, server, type TestApp } from './support/app.js';
import { resetDb } from './support/db.js';

describe('users API', () => {
  let t: TestApp;
  const http = () => request(server(t.app));

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetDb(t.db);
  });

  it('creates a user with the default timezone', async () => {
    const { body } = await http()
      .post('/users')
      .send({ id: 'u1', name: 'Lan' })
      .expect(201);
    expect(body).toEqual({
      data: {
        id: 'u1',
        name: 'Lan',
        timezone: 'Asia/Ho_Chi_Minh',
        createdAt: expect.stringMatching(/Z$/),
        updatedAt: expect.stringMatching(/Z$/),
      },
    });
  });

  it('creates a user with a given timezone and no name', async () => {
    const { body } = await http()
      .post('/users')
      .send({ id: 'u2', timezone: 'Europe/London' })
      .expect(201);
    expect(body.data).toMatchObject({
      id: 'u2',
      name: null,
      timezone: 'Europe/London',
    });
  });

  it('returns 409 for an existing id', async () => {
    await http().post('/users').send({ id: 'u1' }).expect(201);
    const res = await http().post('/users').send({ id: 'u1' }).expect(409);
    expect(res.body).toMatchObject({
      error: 'CONFLICT',
      message: 'User already exists',
    });
  });

  it('lets exactly one of several concurrent creates win', async () => {
    const codes = (
      await Promise.all(
        [1, 2, 3, 4, 5].map(() => http().post('/users').send({ id: 'race' })),
      )
    ).map((r) => r.status);
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(4);
  });

  it('rejects an invalid body with field-level errors', async () => {
    const res = await http()
      .post('/users')
      .send({ id: 'bad id!', timezone: 'Mars/Base' })
      .expect(400);
    expect(
      res.body.details.map((d: { path: string }) => d.path).sort(),
    ).toEqual(['id', 'timezone']);
  });

  it('rejects a NUL in the name with 400, not a database error', async () => {
    const res = await http()
      .post('/users')
      .send({ id: 'u1', name: 'Lan\u0000' })
      .expect(400);
    expect(res.body.details).toEqual([
      {
        path: 'name',
        code: 'custom',
        message: 'name must not contain control characters or invalid Unicode',
      },
    ]);
    await http().get('/users/u1').expect(404);
  });

  it('rejects a NUL in the name on update', async () => {
    await http().post('/users').send({ id: 'u1' }).expect(201);
    const res = await http()
      .patch('/users/u1')
      .send({ name: 'a\u0000b' })
      .expect(400);
    expect(res.body.details[0].path).toBe('name');
  });

  it('gets a user', async () => {
    await http().post('/users').send({ id: 'u1', name: 'Lan' });
    const { body } = await http().get('/users/u1').expect(200);
    expect(body.data).toMatchObject({
      id: 'u1',
      name: 'Lan',
      timezone: 'Asia/Ho_Chi_Minh',
    });
  });

  it('updates the timezone and the update time', async () => {
    const created = (
      await http().post('/users').send({ id: 'u1', name: 'Lan' })
    ).body.data;
    const { body } = await http()
      .patch('/users/u1')
      .send({ timezone: 'Europe/London' })
      .expect(200);
    expect(body.data).toMatchObject({
      id: 'u1',
      name: 'Lan',
      timezone: 'Europe/London',
      createdAt: created.createdAt,
    });
    expect(Date.parse(body.data.updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(created.updatedAt),
    );
    expect((await http().get('/users/u1')).body.data.timezone).toBe(
      'Europe/London',
    );
  });

  it('rejects an empty update', async () => {
    await http().post('/users').send({ id: 'u1' });
    await http().patch('/users/u1').send({}).expect(400);
  });

  it('returns 404 for an unknown user', async () => {
    const res = await http().get('/users/ghost').expect(404);
    expect(res.body).toMatchObject({
      error: 'NOT_FOUND',
      message: 'User not found',
    });
    await http().patch('/users/ghost').send({ name: 'x' }).expect(404);
  });

  it('rejects an invalid user id in the path', async () => {
    const res = await http().get('/users/bad%20id!').expect(400);
    expect(res.body.details[0].path).toBe('userId');
  });
});
