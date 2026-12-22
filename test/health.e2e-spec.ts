import type { Pool } from 'pg';
import request from 'supertest';
import { PG_POOL } from '../src/database/database.module.js';
import { createTestApp, server, type TestApp } from './support/app.js';

describe('GET /health', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 200 with the standard health check body', async () => {
    const res = await request(server(t.app)).get('/health').expect(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      info: { database: { status: 'up' } },
    });
  });

  it('returns 503 in the same shape when the database is unreachable', async () => {
    vi.spyOn(t.app.get<Pool>(PG_POOL), 'query').mockRejectedValueOnce(
      new Error('connect ECONNREFUSED') as never,
    );
    const res = await request(server(t.app)).get('/health').expect(503);
    expect(res.body).toEqual({
      status: 'error',
      info: {},
      error: { database: { status: 'down', message: 'Database unreachable' } },
      details: {
        database: { status: 'down', message: 'Database unreachable' },
      },
    });
  });
});
