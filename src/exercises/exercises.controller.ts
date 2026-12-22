import { Controller, Get, HttpCode, HttpStatus, Query } from '@nestjs/common';
import { MESSAGES } from '../common/api-messages.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ExerciseCatalogService } from './exercise-catalog.service.js';
import { buildListExercisesQuerySchema } from './exercises.schemas.js';

@Controller()
export class ExercisesController {
  private readonly listQuery: ZodValidationPipe<
    ReturnType<typeof buildListExercisesQuerySchema>
  >;

  constructor(private readonly catalog: ExerciseCatalogService) {
    this.listQuery = new ZodValidationPipe(
      buildListExercisesQuerySchema(() => this.catalog.muscleGroupCodes()),
    );
  }

  /** The shared catalog, for clients to discover exercise names. Exercises clients typed in are not listed. */
  @Get('exercises')
  @HttpCode(HttpStatus.OK)
  async list(@Query() query: unknown) {
    const filter = this.listQuery.transform(query, { type: 'query' });
    const rows = await this.catalog.listCatalog(filter);
    return {
      data: rows.map((row) => ({
        id: String(row.id),
        name: row.name,
        muscleGroups: row.muscleGroups,
      })),
      message: rows.length === 0 ? MESSAGES.exercises.NONE_FOUND : null,
    };
  }

  @Get('muscle-groups')
  @HttpCode(HttpStatus.OK)
  muscleGroups() {
    return { data: this.catalog.muscleGroups() };
  }
}
