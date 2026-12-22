import { z } from 'zod';

export const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;

/** The longest timeout accepted: 10 minutes. */
const MAX_TIMEOUT_MS = 600_000;

/** A timeout in milliseconds; 0 turns it off. */
const timeoutMs = (fallback: number) =>
  z.coerce.number().int().min(0).max(MAX_TIMEOUT_MS).default(fallback);

export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  EXERCISE_CATALOG_PATH: z.string().min(1).default('config/exercises.json'),
  /** Most connections the service opens to PostgreSQL. */
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /** Longest a single query may run before PostgreSQL cancels it. */
  DB_STATEMENT_TIMEOUT_MS: timeoutMs(5_000),
  /** Longest a request waits for a connection, free in the pool or newly opened. */
  DB_CONNECTION_TIMEOUT_MS: timeoutMs(3_000),
  /** Longest a transaction may sit idle before PostgreSQL ends its session. */
  DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: timeoutMs(10_000),
});

export type Env = z.infer<typeof envSchema>;

/** Validates the process environment at boot, listing every invalid key at once. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `  ${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(
      `Invalid environment configuration:\n${problems.join('\n')}`,
    );
  }
  return result.data;
}
