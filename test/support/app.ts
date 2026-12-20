import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { CLOCK, type Clock } from '../../src/common/clock.js';
import { localDate } from '../../src/common/dates.js';
import { configureApp } from '../../src/configure-app.js';
import { DRIZZLE, type Db } from '../../src/database/database.module.js';

/** A clock frozen at one instant. */
export function fixedClock(iso: string): Clock {
  const now = new Date(iso);
  return {
    now: () => new Date(now),
    today: (timeZone) => localDate(now, timeZone),
  };
}

export type TestApp = {
  app: NestExpressApplication;
  db: Db;
  close: () => Promise<void>;
};

/** The real app against the test database, set up like `main.ts`, optionally with a fixed clock. */
export async function createTestApp(
  options: { clock?: Clock } = {},
): Promise<TestApp> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.clock)
    builder = builder.overrideProvider(CLOCK).useValue(options.clock);
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({
    bodyParser: false,
  });
  configureApp(app);
  await app.init();
  return { app, db: app.get<Db>(DRIZZLE), close: () => app.close() };
}

export function server(app: INestApplication) {
  return app.getHttpServer() as Parameters<
    typeof import('supertest').default
  >[0];
}
