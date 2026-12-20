import { validateEnv } from './env.schema.js';

describe('validateEnv', () => {
  it('applies defaults', () => {
    const env = validateEnv({
      DATABASE_URL: 'postgres://u:p@localhost:5432/db',
    });
    expect(env.PORT).toBe(3000);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.EXERCISE_CATALOG_PATH).toBe('config/exercises.json');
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
