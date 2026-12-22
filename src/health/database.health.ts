import { Inject, Injectable, Logger } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import { Pool } from 'pg';
import { MESSAGES } from '../common/api-messages.js';
import { PG_POOL } from '../database/database.module.js';

@Injectable()
export class DatabaseHealthIndicator {
  private readonly logger = new Logger(DatabaseHealthIndicator.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly indicators: HealthIndicatorService,
  ) {}

  async check(key = 'database') {
    const indicator = this.indicators.check(key);
    try {
      await this.pool.query('SELECT 1');
      return indicator.up();
    } catch (error) {
      // Driver errors stay in the logs; the public health response only says the database is down.
      this.logger.warn(
        { event: 'db_health_check_failed', err: error },
        'Database health check failed',
      );
      return indicator.down({ message: MESSAGES.health.DATABASE_UNREACHABLE });
    }
  }
}
