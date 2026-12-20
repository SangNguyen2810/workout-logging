import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';

// Fixed key for pg_advisory_lock, so instances starting together migrate one at a time.
const MIGRATIONS_LOCK_KEY = 727_001;

// Resolves to <repo>/drizzle from both src/database (tests) and dist/database (built app).
const MIGRATIONS_FOLDER = path.resolve(import.meta.dirname, '../../drizzle');

export async function runMigrations(databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATIONS_LOCK_KEY]);
    try {
      await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [
        MIGRATIONS_LOCK_KEY,
      ]);
    }
  } finally {
    await client.end();
  }
}

// Run directly: `node dist/database/migrate.js` (used by the container entrypoint).
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL is required');
    process.exit(1);
  }
  try {
    await runMigrations(databaseUrl);
    console.log('Migrations applied');
  } catch (error) {
    console.error('Migrations failed', error);
    process.exit(1);
  }
}
