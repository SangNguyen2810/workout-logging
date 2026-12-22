import type { ConfigService } from '@nestjs/config';
import { validateEnv, type Env } from '../config/env.schema.js';
import { poolConfig } from './database.module.js';

const configFrom = (raw: Record<string, string>) => {
  const env = validateEnv({ DATABASE_URL: 'postgres://x', ...raw });
  return { get: (key: keyof Env) => env[key] } as ConfigService<Env, true>;
};

describe('poolConfig', () => {
  it('applies the size and timeouts, with the client-side query timeout 1 s past the statement timeout', () => {
    expect(poolConfig(configFrom({}))).toEqual({
      connectionString: 'postgres://x',
      max: 10,
      connectionTimeoutMillis: 3000,
      statement_timeout: 5000,
      query_timeout: 6000,
      idle_in_transaction_session_timeout: 10_000,
    });
  });

  it('follows a custom statement timeout', () => {
    expect(
      poolConfig(configFrom({ DB_STATEMENT_TIMEOUT_MS: '200' })).query_timeout,
    ).toBe(1200);
  });

  it('turns the client-side query timeout off with the statement timeout', () => {
    const config = poolConfig(configFrom({ DB_STATEMENT_TIMEOUT_MS: '0' }));
    expect(config.statement_timeout).toBe(0);
    expect(config.query_timeout).toBe(0);
  });
});
