import { inject } from 'vitest';

// Runs before each e2e file's imports: AppModule validates the environment as soon as it is imported.
process.env.DATABASE_URL = inject('databaseUrl');
process.env.LOG_LEVEL = 'silent';
