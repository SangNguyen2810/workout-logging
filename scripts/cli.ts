import { NestFactory } from '@nestjs/core';

/** `--name=value` arguments with defaults. */
export function args<T extends Record<string, string>>(defaults: T): T {
  const out: Record<string, string> = { ...defaults };
  for (const arg of process.argv.slice(2)) {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (match) out[match[1]] = match[2];
  }
  return out as T;
}

/**
 * The service's own modules without the HTTP server. Startup syncs the exercise catalog. Seeding runs
 * bulk inserts and VACUUM, so the statement timeout is off unless set. AppModule validates the
 * environment when it is imported, so it is imported after these defaults are set.
 */
export async function appContext() {
  process.env.LOG_LEVEL ??= 'warn';
  process.env.DB_STATEMENT_TIMEOUT_MS ??= '0';
  const { AppModule } = await import('../src/app.module.js');
  return NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
}

/** Deterministic pseudo-random numbers, so a seed run is reproducible. */
export function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
