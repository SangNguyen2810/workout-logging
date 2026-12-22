import {
  Global,
  Inject,
  Logger,
  Module,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import type { Env } from '../config/env.schema.js';
import * as schema from './schema.js';

export const PG_POOL = Symbol('PG_POOL');
export const DRIZZLE = Symbol('DRIZZLE');

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** How much longer than the statement timeout the client waits before giving up on a query itself. */
export const QUERY_TIMEOUT_MARGIN_MS = 1_000;

/**
 * Pool size and timeouts, so a slow or unreachable database fails a request quickly instead of
 * holding it and its connection. The two session timeouts are set on every connection at startup;
 * 0 turns a timeout off. `statement_timeout` is enforced by PostgreSQL, so a frozen or partitioned
 * database can't apply it: the client-side `query_timeout`, a little longer, is the backstop.
 * Migrations use their own client and are not affected.
 */
export function poolConfig(config: ConfigService<Env, true>): PoolConfig {
  const statementTimeout = config.get('DB_STATEMENT_TIMEOUT_MS', {
    infer: true,
  });
  return {
    connectionString: config.get('DATABASE_URL', { infer: true }),
    max: config.get('DB_POOL_MAX', { infer: true }),
    connectionTimeoutMillis: config.get('DB_CONNECTION_TIMEOUT_MS', {
      infer: true,
    }),
    statement_timeout: statementTimeout,
    query_timeout:
      statementTimeout > 0 ? statementTimeout + QUERY_TIMEOUT_MARGIN_MS : 0,
    idle_in_transaction_session_timeout: config.get(
      'DB_IDLE_IN_TRANSACTION_TIMEOUT_MS',
      { infer: true },
    ),
  };
}

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        const pool = new Pool(poolConfig(config));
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
