import { count } from 'drizzle-orm';
import { Client, type Pool, type PoolClient } from 'pg';
import request from 'supertest';
import { PG_POOL } from '../src/database/database.module.js';
import { isDatabaseUnavailable } from '../src/database/pg-errors.js';
import { workoutEntries } from '../src/database/schema.js';
import { createTestApp, server, type TestApp } from './support/app.js';
import {
  createTestDb,
  databaseUrl,
  insertUser,
  resetDb,
} from './support/db.js';

const UNAVAILABLE = {
  statusCode: 503,
  error: 'SERVICE_UNAVAILABLE',
  message: 'The service is temporarily unavailable. Retry shortly',
  details: [],
};

/** Opens a transaction on another connection that locks `table`, so the app's queries on it wait. */
async function lockTable(pool: Pool, table: string): Promise<PoolClient> {
  const client = await pool.connect();
  await client.query('BEGIN');
  await client.query(`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`);
  return client;
}

async function unlock(client: PoolClient): Promise<void> {
  await client.query('ROLLBACK');
  client.release();
}

describe('database timeouts', () => {
  const outside = createTestDb();

  afterAll(async () => {
    await outside.pool.end();
  });

  describe('with the default settings', () => {
    let t: TestApp;

    beforeAll(async () => {
      t = await createTestApp();
    });
    afterAll(async () => {
      await t.close();
    });

    it('sets the session timeouts on every connection and sizes the pool', async () => {
      const pool = t.app.get<Pool>(PG_POOL);
      const statement = await pool.query<{ statement_timeout: string }>(
        'SHOW statement_timeout',
      );
      const idle = await pool.query<{
        idle_in_transaction_session_timeout: string;
      }>('SHOW idle_in_transaction_session_timeout');
      expect(statement.rows[0].statement_timeout).toBe('5s');
      expect(idle.rows[0].idle_in_transaction_session_timeout).toBe('10s');
      expect(pool.options).toMatchObject({
        max: 10,
        connectionTimeoutMillis: 3000,
        query_timeout: 6000,
      });
    });
  });

  describe('when a query runs past the statement timeout', () => {
    let t: TestApp;

    beforeAll(async () => {
      t = await createTestApp({ env: { DB_STATEMENT_TIMEOUT_MS: '200' } });
    });
    afterAll(async () => {
      await t.close();
    });
    beforeEach(async () => {
      await resetDb(t.db);
      await insertUser(t.db, 'u1');
    });

    it('answers 503 with Retry-After, then serves the next request normally', async () => {
      const lock = await lockTable(outside.pool, 'users');
      try {
        const res = await request(server(t.app)).get('/users/u1').expect(503);
        expect(res.headers['retry-after']).toBe('5');
        expect(res.body).toMatchObject(UNAVAILABLE);
        expect(res.body.requestId).toEqual(expect.any(String));
      } finally {
        await unlock(lock);
      }
      await request(server(t.app)).get('/users/u1').expect(200);
    });

    it('rolls back a log that times out, so nothing is half saved', async () => {
      const lock = await lockTable(outside.pool, 'workout_sets');
      try {
        await request(server(t.app))
          .post('/users/u1/workouts')
          .send({
            entries: [
              {
                performedAt: '2026-12-15T01:00:00Z',
                exerciseName: 'Bench Press',
                sets: [{ reps: 5, weight: 100, unit: 'kg' }],
              },
            ],
          })
          .expect(503);
      } finally {
        await unlock(lock);
      }
      const [{ n }] = await t.db.select({ n: count() }).from(workoutEntries);
      expect(n).toBe(0);
    });
  });

  describe('when the pool has no free connection in time', () => {
    let t: TestApp;

    beforeAll(async () => {
      t = await createTestApp({
        env: { DB_POOL_MAX: '1', DB_CONNECTION_TIMEOUT_MS: '200' },
      });
      await resetDb(t.db);
      await insertUser(t.db, 'u1');
    });
    afterAll(async () => {
      await t.close();
    });

    it('answers 503, then recovers once a connection is free', async () => {
      const held = await t.app.get<Pool>(PG_POOL).connect();
      try {
        const res = await request(server(t.app)).get('/users/u1').expect(503);
        expect(res.headers['retry-after']).toBe('5');
        expect(res.body).toMatchObject(UNAVAILABLE);
      } finally {
        held.release();
      }
      await request(server(t.app)).get('/users/u1').expect(200);
    });
  });

  it("recognizes the driver's own timeout for a query the server never answers", async () => {
    // A query outlasting query_timeout gets the same error a frozen database causes.
    const client = new Client({
      connectionString: databaseUrl(),
      query_timeout: 100,
    });
    await client.connect();
    try {
      const error = await client
        .query('SELECT pg_sleep(1)')
        .catch((e: unknown) => e);
      expect((error as Error).message).toBe('Query read timeout');
      expect(isDatabaseUnavailable(error)).toBe(true);
    } finally {
      await client.end();
    }
  });
});
