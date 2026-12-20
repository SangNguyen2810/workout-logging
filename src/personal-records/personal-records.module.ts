import { Module } from '@nestjs/common';
import { ExercisesModule } from '../exercises/exercises.module.js';
import { UnitsModule } from '../units/units.module.js';
import { UsersModule } from '../users/users.module.js';
import { PersonalRecordsController } from './personal-records.controller.js';
import { PersonalRecordsRepository } from './personal-records.repository.js';
import { PersonalRecordsService } from './personal-records.service.js';

@Module({
  imports: [UsersModule, ExercisesModule, UnitsModule],
  controllers: [PersonalRecordsController],
  providers: [PersonalRecordsRepository, PersonalRecordsService],
})
export class PersonalRecordsModule {}
