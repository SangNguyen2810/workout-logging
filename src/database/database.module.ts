import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { Env } from '../config/env.schema.js';
import * as schema from './schema.js';

export const PG_POOL = Symbol('PG_POOL');
export const DRIZZLE = Symbol('DRIZZLE');

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const pool = new Pool({
          connectionString: config.get('DATABASE_URL', { infer: true }),
        });
        // An idle client can fail when the database restarts. Without a listener Node treats the
        // event as unhandled and exits; with one, the pool drops the client and reconnects on demand.
        const logger = new Logger('Database');
        pool.on('error', (error) =>
          logger.warn(
            { event: 'db_idle_client_error', err: error },
            'Idle database client failed',
          ),
        );
        return pool;
      },
    },
    {
      provide: DRIZZLE,
      inject: [PG_POOL],
      useFactory: (pool: Pool): Db => drizzle(pool, { schema }),
    },
  ],
  exports: [PG_POOL, DRIZZLE],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  private readonly logger = new Logger('Database');

  async onApplicationShutdown(signal?: string): Promise<void> {
    await this.pool.end();
    this.logger.log(
      { event: 'shutdown', signal: signal ?? null },
      'Database pool closed',
    );
  }
}
