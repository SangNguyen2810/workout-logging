import { z } from 'zod';

/**
 * An optional `muscleGroup` that must be a known code. The codes are read when each request is
 * validated, not when the schema is built, so the filter never uses a list captured before the
 * catalog synced and follows a re-sync.
 */
export function buildMuscleGroupFilter(getCodes: () => readonly string[]) {
  return z
    .string()
    .superRefine((value, ctx) => {
      const codes = getCodes();
      if (!codes.includes(value)) {
        ctx.addIssue({
          code: 'custom',
          message: `muscleGroup must be one of: ${[...codes].sort().join(', ')}`,
        });
      }
    })
    .optional();
}
