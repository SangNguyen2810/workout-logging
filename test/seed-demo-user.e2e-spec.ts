import { eq } from 'drizzle-orm';
import type { Pool } from 'pg';
import type { Db } from '../src/database/database.module.js';
import { users } from '../src/database/schema.js';
import { DEMO_USER, seedDemoUser } from '../src/database/seed-demo-user.js';
import { createTestDb, databaseUrl, resetDb } from './support/db.js';

describe('seedDemoUser', () => {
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
  });

  it('creates the demo client with the default timezone, and is safe to run again', async () => {
    await seedDemoUser(databaseUrl());
    await seedDemoUser(databaseUrl());
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.id, DEMO_USER.id));
    expect(rows).toEqual([
      expect.objectContaining({
        id: 'demo-client',
        name: 'Demo client',
        timezone: 'Asia/Ho_Chi_Minh',
      }),
    ]);
  });

  it('leaves an existing demo client unchanged', async () => {
    await db
      .insert(users)
      .values({ id: DEMO_USER.id, name: 'Renamed', timezone: 'Europe/London' });
    await seedDemoUser(databaseUrl());
    const [row] = await db
      .select()
      .from(users)
      .where(eq(users.id, DEMO_USER.id));
    expect(row).toMatchObject({ name: 'Renamed', timezone: 'Europe/London' });
  });
});
