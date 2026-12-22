import { z } from 'zod';
import { MESSAGES } from '../common/api-messages.js';
import { typeError } from '../common/fields.js';

/**
 * An optional `muscleGroup` that must be a known code. The codes are read when each request is
 * validated, not when the schema is built, so the filter never uses a list captured before the
 * catalog synced and follows a re-sync.
 */
export function buildMuscleGroupFilter(getCodes: () => readonly string[]) {
  return z
    .string({ error: typeError('muscleGroup', 'a string', 'query') })
    .superRefine((value, ctx) => {
      const codes = getCodes();
      if (!codes.includes(value)) {
        ctx.addIssue({
          code: 'custom',
          message: MESSAGES.exercises.MUSCLE_GROUP_INVALID(codes),
        });
      }
    })
    .optional();
}
