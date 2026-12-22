import { z } from 'zod';
import { textField } from '../common/fields.js';
import { buildMuscleGroupFilter } from './muscle-group-filter.js';

export function buildListExercisesQuerySchema(
  getMuscleGroupCodes: () => readonly string[],
) {
  return z.strictObject({
    search: textField('search', { max: 100, source: 'query' }).optional(),
    muscleGroup: buildMuscleGroupFilter(getMuscleGroupCodes),
  });
}
