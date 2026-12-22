import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CLOCK, type Clock } from '../common/clock.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { userIdParamsSchema } from '../users/users.schemas.js';
import { ExerciseCatalogService } from '../exercises/exercise-catalog.service.js';
import {
  buildHistoryQuerySchema,
  buildLogWorkoutsSchema,
  idempotencyKeySchema,
} from './workouts.schemas.js';
import { WorkoutsService } from './workouts.service.js';

const userIdPipe = new ZodValidationPipe(userIdParamsSchema);
const headersPipe = new ZodValidationPipe(idempotencyKeySchema);

@Controller('users/:userId/workouts')
export class WorkoutsController {
  private readonly historyQuery: ZodValidationPipe<
    ReturnType<typeof buildHistoryQuerySchema>
  >;

  constructor(
    private readonly workouts: WorkoutsService,
    catalog: ExerciseCatalogService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {
    // Reads the codes per request, so it never validates against a list from before the catalog synced.
    this.historyQuery = new ZodValidationPipe(
      buildHistoryQuerySchema(() => catalog.muscleGroupCodes()),
    );
  }

  @Get()
  @HttpCode(HttpStatus.OK)
  async history(
    @Param(userIdPipe) params: { userId: string },
    @Query() query: unknown,
  ) {
    return this.workouts.history(
      params.userId,
      this.historyQuery.transform(query, { type: 'query' }),
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async log(
    @Param(userIdPipe) params: { userId: string },
    @Headers() headers: unknown,
    @Body() rawBody: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { 'idempotency-key': idempotencyKey } = headersPipe.transform(
      headers,
      { type: 'custom' },
    );
    // performedAt is bounded by the current time, so the body schema is built per request.
    const body = new ZodValidationPipe(
      buildLogWorkoutsSchema(this.clock.now()),
    ).transform(rawBody, { type: 'body' });

    const { data, replayed } = await this.workouts.log(
      params.userId,
      body,
      idempotencyKey,
    );
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return { data };
  }
}
