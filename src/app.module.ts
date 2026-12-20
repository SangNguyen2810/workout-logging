import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { AllExceptionsFilter } from './common/all-exceptions.filter.js';
import { ClockModule } from './common/clock.js';
import { requestId } from './common/request-id.js';
import { validateEnv, type Env } from './config/env.schema.js';
import { DatabaseModule } from './database/database.module.js';
import { ExercisesModule } from './exercises/exercises.module.js';
import { HealthModule } from './health/health.module.js';
import { PersonalRecordsModule } from './personal-records/personal-records.module.js';
import { UsersModule } from './users/users.module.js';
import { WorkoutsModule } from './workouts/workouts.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL', { infer: true }),
          genReqId: requestId,
          redact: ['req.headers.authorization'],
          transport:
            process.env.NODE_ENV === 'production'
              ? undefined
              : { target: 'pino-pretty' },
        },
      }),
    }),
    ClockModule,
    DatabaseModule,
    HealthModule,
    ExercisesModule,
    UsersModule,
    WorkoutsModule,
    PersonalRecordsModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: AllExceptionsFilter }],
})
export class AppModule {}
