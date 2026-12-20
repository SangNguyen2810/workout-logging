import { Module } from '@nestjs/common';
import { ExercisesModule } from '../exercises/exercises.module.js';
import { UnitsModule } from '../units/units.module.js';
import { UsersModule } from '../users/users.module.js';
import { WorkoutsController } from './workouts.controller.js';
import { WorkoutsRepository } from './workouts.repository.js';
import { WorkoutsService } from './workouts.service.js';

@Module({
  imports: [UsersModule, ExercisesModule, UnitsModule],
  controllers: [WorkoutsController],
  providers: [WorkoutsRepository, WorkoutsService],
})
export class WorkoutsModule {}
