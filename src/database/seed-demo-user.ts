import { pathToFileURL } from 'node:url';
import { Client } from 'pg';

export const DEMO_USER = { id: 'demo-client', name: 'Demo client' } as const;

/** Creates the demo client used to try the API locally. Safe to run on every start. */
export async function seedDemoUser(databaseUrl: string): Promise<void> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      'INSERT INTO users (id, name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING',
      [DEMO_USER.id, DEMO_USER.name],
    );
  } finally {
    await client.end();
  }
}

// Run directly: `node dist/database/seed-demo-user.js` (the container entrypoint, when SEED_DEMO_USER=true).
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
    await seedDemoUser(databaseUrl);
    console.log(`Demo user ${DEMO_USER.id} is ready`);
  } catch (error) {
    console.error('Seeding the demo user failed', error);
    process.exit(1);
  }
}
