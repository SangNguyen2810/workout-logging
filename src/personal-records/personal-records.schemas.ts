import { z } from 'zod';
import { MESSAGES } from '../common/api-messages.js';
import { isValidIsoDate } from '../common/dates.js';
import { isoDateField, textField, unitField } from '../common/fields.js';
import { BASE_UNIT } from '../units/units.registry.js';

export const prQuerySchema = z
  .strictObject({
    exercise: textField('exercise', { max: 100, source: 'query' }),
    unit: unitField('query').default(BASE_UNIT),
    from: isoDateField('from').optional(),
    to: isoDateField('to').optional(),
    compareFrom: isoDateField('compareFrom').optional(),
    compareTo: isoDateField('compareTo').optional(),
  })
  .superRefine((q, ctx) => {
    const pair = (start: 'from' | 'compareFrom', end: 'to' | 'compareTo') => {
      const [a, b] = [q[start], q[end]];
      if (a !== undefined && b === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [end],
          message: MESSAGES.personalRecords.GIVEN_TOGETHER(start, end),
        });
      } else if (a === undefined && b !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [start],
          message: MESSAGES.personalRecords.GIVEN_TOGETHER(start, end),
        });
      } else if (
        // Only compares real days; a malformed one already has its own error.
        a !== undefined &&
        b !== undefined &&
        isValidIsoDate(a) &&
        isValidIsoDate(b) &&
        a > b
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [end],
          message: MESSAGES.personalRecords.END_BEFORE_START(start, end),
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
        message: MESSAGES.personalRecords.COMPARE_NEEDS_PERIOD,
      });
    }
  });

export type PrQuery = z.output<typeof prQuerySchema>;
