import { z } from 'zod';
import { BASE_UNIT } from '../units/units.registry.js';
import { isoDateSchema, unitSchema } from '../workouts/workouts.schemas.js';

export const prQuerySchema = z
  .strictObject({
    exercise: z.string().trim().min(1).max(100),
    unit: unitSchema.default(BASE_UNIT),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    compareFrom: isoDateSchema.optional(),
    compareTo: isoDateSchema.optional(),
  })
  .superRefine((q, ctx) => {
    const pair = (start: 'from' | 'compareFrom', end: 'to' | 'compareTo') => {
      const [a, b] = [q[start], q[end]];
      if (a !== undefined && b === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [end],
          message: `${start} and ${end} must be given together`,
        });
      } else if (a === undefined && b !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [start],
          message: `${start} and ${end} must be given together`,
        });
      } else if (a !== undefined && b !== undefined && a > b) {
        ctx.addIssue({
          code: 'custom',
          path: [end],
          message: `${end} must be on or after ${start}`,
        });
      }
    };
    pair('from', 'to');
    pair('compareFrom', 'compareTo');
    if (
      (q.compareFrom !== undefined || q.compareTo !== undefined) &&
      q.from === undefined &&
      q.to === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['compareFrom'],
        message: 'compareFrom and compareTo can only be given with from and to',
      });
    }
  });

export type PrQuery = z.output<typeof prQuerySchema>;
