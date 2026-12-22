import { validateEnv } from './env.schema.js';

describe('validateEnv', () => {
  it('applies defaults', () => {
    const env = validateEnv({
      DATABASE_URL: 'postgres://u:p@localhost:5432/db',
    });
    expect(env.PORT).toBe(3000);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.EXERCISE_CATALOG_PATH).toBe('config/exercises.json');
    expect(env.DB_POOL_MAX).toBe(10);
    expect(env.DB_STATEMENT_TIMEOUT_MS).toBe(5_000);
    expect(env.DB_CONNECTION_TIMEOUT_MS).toBe(3_000);
    expect(env.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS).toBe(10_000);
  });

  it('coerces database settings from strings and accepts 0 to turn a timeout off', () => {
    const env = validateEnv({
      DATABASE_URL: 'postgres://x',
      DB_POOL_MAX: '25',
      DB_STATEMENT_TIMEOUT_MS: '0',
      DB_CONNECTION_TIMEOUT_MS: '1500',
      DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: '0',
    });
    expect(env).toMatchObject({
      DB_POOL_MAX: 25,
      DB_STATEMENT_TIMEOUT_MS: 0,
      DB_CONNECTION_TIMEOUT_MS: 1500,
      DB_IDLE_IN_TRANSACTION_TIMEOUT_MS: 0,
    });
  });

  it.each([
    ['DB_POOL_MAX', '0'],
    ['DB_POOL_MAX', '101'],
    ['DB_POOL_MAX', '2.5'],
    ['DB_STATEMENT_TIMEOUT_MS', '-1'],
    ['DB_STATEMENT_TIMEOUT_MS', '600001'],
    ['DB_CONNECTION_TIMEOUT_MS', 'soon'],
    ['DB_IDLE_IN_TRANSACTION_TIMEOUT_MS', '1e99'],
  ])('rejects %s=%s and names the key', (key, value) => {
    expect(() =>
      validateEnv({ DATABASE_URL: 'postgres://x', [key]: value }),
    ).toThrow(new RegExp(key));
  });

  it('coerces PORT from a string', () => {
    const env = validateEnv({
      DATABASE_URL: 'postgres://u:p@localhost:5432/db',
      PORT: '8080',
    });
    expect(env.PORT).toBe(8080);
  });

  it('lists every invalid key', () => {
    expect(() => validateEnv({ PORT: 'abc' })).toThrow(
      /DATABASE_URL[\s\S]*PORT|PORT[\s\S]*DATABASE_URL/,
    );
  });

  it('rejects an unknown log level', () => {
    expect(() =>
      validateEnv({ DATABASE_URL: 'postgres://x', LOG_LEVEL: 'verbose' }),
    ).toThrow(/LOG_LEVEL/);
  });
});
