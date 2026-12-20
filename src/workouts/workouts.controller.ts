import {
  Body,
  Controller,
  Headers,
  Inject,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CLOCK, type Clock } from '../common/clock.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { userIdParamsSchema } from '../users/users.schemas.js';
import {
  buildLogWorkoutsSchema,
  idempotencyKeySchema,
} from './workouts.schemas.js';
import { WorkoutsService } from './workouts.service.js';

const userIdPipe = new ZodValidationPipe(userIdParamsSchema);
const headersPipe = new ZodValidationPipe(idempotencyKeySchema);

@Controller('users/:userId/workouts')
export class WorkoutsController {
  constructor(
    private readonly workouts: WorkoutsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Post()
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
