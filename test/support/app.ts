import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { CLOCK, type Clock } from '../../src/common/clock.js';
import { validateEnv } from '../../src/config/env.schema.js';
import { configureApp } from '../../src/configure-app.js';
import { DRIZZLE, type Db } from '../../src/database/database.module.js';

export { fixedClock } from '../../src/common/clock.js';

export type TestApp = {
  app: NestExpressApplication;
  db: Db;
  close: () => Promise<void>;
};

/**
 * The real app against the test database, set up like `main.ts`, optionally with a fixed clock and
 * environment overrides (validated like the real environment).
 */
export async function createTestApp(
  options: { clock?: Clock; env?: Record<string, string> } = {},
): Promise<TestApp> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.clock)
    builder = builder.overrideProvider(CLOCK).useValue(options.clock);
  if (options.env)
    builder = builder
      .overrideProvider(ConfigService)
      .useValue(
        new ConfigService(validateEnv({ ...process.env, ...options.env })),
      );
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
