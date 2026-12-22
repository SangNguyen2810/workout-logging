import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Query,
} from '@nestjs/common';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { userIdParamsSchema } from '../users/users.schemas.js';
import { prQuerySchema, type PrQuery } from './personal-records.schemas.js';
import { PersonalRecordsService } from './personal-records.service.js';

@Controller('users/:userId/personal-records')
export class PersonalRecordsController {
  constructor(private readonly personalRecords: PersonalRecordsService) {}

  @Get()
  @HttpCode(HttpStatus.OK)
  get(
    @Param(new ZodValidationPipe(userIdParamsSchema))
    params: { userId: string },
    @Query(new ZodValidationPipe(prQuerySchema)) query: PrQuery,
  ) {
    return this.personalRecords.get(params.userId, query);
  }
}
