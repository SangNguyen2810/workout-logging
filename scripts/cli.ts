import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module.js';

/** `--name=value` arguments with defaults. */
export function args<T extends Record<string, string>>(defaults: T): T {
  const out: Record<string, string> = { ...defaults };
  for (const arg of process.argv.slice(2)) {
    const match = /^--([^=]+)=(.*)$/.exec(arg);
    if (match) out[match[1]] = match[2];
  }
  return out as T;
}

/** The service's own modules without the HTTP server. Startup syncs the exercise catalog. */
export async function appContext() {
  process.env.LOG_LEVEL ??= 'warn';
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
