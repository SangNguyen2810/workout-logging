import { z } from 'zod';
import { buildMuscleGroupFilter } from './muscle-group-filter.js';

export function buildListExercisesQuerySchema(
  getMuscleGroupCodes: () => readonly string[],
) {
  return z.strictObject({
    search: z.string().trim().min(1).max(100).optional(),
    muscleGroup: buildMuscleGroupFilter(getMuscleGroupCodes),
  });
}
