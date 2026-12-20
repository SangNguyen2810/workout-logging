import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { loadCatalogFile } from './catalog-file.js';
import {
  CATALOG_SOURCE,
  ExerciseCatalogService,
  type CatalogSource,
} from './exercise-catalog.service.js';
import { ExercisesController } from './exercises.controller.js';
import { ExercisesRepository } from './exercises.repository.js';

@Module({
  controllers: [ExercisesController],
  providers: [
    ExercisesRepository,
    ExerciseCatalogService,
    {
      provide: CATALOG_SOURCE,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): CatalogSource => {
        const path = config.get('EXERCISE_CATALOG_PATH', { infer: true });
        return { load: () => loadCatalogFile(path) };
      },
    },
  ],
  exports: [ExerciseCatalogService],
})
export class ExercisesModule {}
