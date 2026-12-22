import { z } from 'zod';
import { MESSAGES } from '../common/api-messages.js';
import { isValidIsoDate, parseUtcInstant } from '../common/dates.js';
import {
  isoDateField,
  objectError,
  textField,
  typeError,
  unitField,
} from '../common/fields.js';
import { buildMuscleGroupFilter } from '../exercises/muscle-group-filter.js';
import { toKg } from '../units/unit-converter.js';

const EARLIEST_PERFORMED_AT = new Date('2000-01-01T00:00:00Z');
const FUTURE_TOLERANCE_MS = 5 * 60_000;
const MAX_WEIGHT_KG = 1000;
const WEIGHT_DECIMALS = 1;
const MAX_ENTRIES = 100;
const MAX_SETS = 50;
const MAX_REPS = 1000;
const MAX_NAME_LENGTH = 100;
const MAX_LIMIT = 100;
const MAX_CURSOR_LENGTH = 500;

/** True when `value` has at most `WEIGHT_DECIMALS` decimal places, allowing for float noise. */
function hasAllowedDecimals(value: number): boolean {
  const scaled = value * 10 ** WEIGHT_DECIMALS;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

/** Request schema for bulk logging. `now` bounds `performedAt`, so it is built per request. */
export function buildLogWorkoutsSchema(now: Date) {
  const latest = new Date(now.getTime() + FUTURE_TOLERANCE_MS);

  const performedAt = z
    .string({
      error: (issue) =>
        issue.input === undefined
          ? MESSAGES.common.REQUIRED('performedAt')
          : MESSAGES.workouts.PERFORMED_AT_UTC,
    })
    .transform((value, ctx) => {
      const instant = parseUtcInstant(value);
      if (!instant) {
        ctx.addIssue({
          code: 'custom',
          message: MESSAGES.workouts.PERFORMED_AT_UTC,
        });
        return z.NEVER;
      }
      if (instant < EARLIEST_PERFORMED_AT) {
        ctx.addIssue({
          code: 'custom',
          message: MESSAGES.workouts.PERFORMED_AT_TOO_EARLY,
        });
        return z.NEVER;
      }
      if (instant > latest) {
        ctx.addIssue({
          code: 'custom',
          message: MESSAGES.workouts.PERFORMED_AT_FUTURE,
        });
        return z.NEVER;
      }
      return instant;
    });

  const repsRange = MESSAGES.common.INT_RANGE('reps', 1, MAX_REPS);
  const set = z
    .strictObject(
      {
        reps: z
          .number({ error: typeError('reps', 'a whole number') })
          .int(repsRange)
          .min(1, repsRange)
          .max(MAX_REPS, repsRange),
        weight: z
          .number({ error: typeError('weight', 'a number') })
          .min(0, MESSAGES.workouts.WEIGHT_NEGATIVE)
          .refine(hasAllowedDecimals, MESSAGES.workouts.WEIGHT_DECIMALS),
        unit: unitField(),
      },
      { error: objectError(MESSAGES.common.ITEM_NOT_OBJECT('set')) },
    )
    .superRefine((s, ctx) => {
      if (toKg(s.weight, s.unit) > MAX_WEIGHT_KG) {
        ctx.addIssue({
          code: 'too_big',
          origin: 'number',
          maximum: MAX_WEIGHT_KG,
          inclusive: true,
          path: ['weight'],
          message: MESSAGES.workouts.WEIGHT_TOO_HIGH(MAX_WEIGHT_KG),
        });
      }
    });

  const setsCount = MESSAGES.common.COUNT_RANGE('sets', 1, MAX_SETS);
  const entry = z.strictObject(
    {
      performedAt,
      exerciseName: textField('exerciseName', { max: MAX_NAME_LENGTH }),
      sets: z
        .array(set, { error: typeError('sets', 'an array') })
        .min(1, setsCount)
        .max(MAX_SETS, setsCount),
    },
    { error: objectError(MESSAGES.common.ITEM_NOT_OBJECT('entry')) },
  );

  const entriesCount = MESSAGES.common.COUNT_RANGE('entries', 1, MAX_ENTRIES);
  return z.strictObject(
    {
      entries: z
        .array(entry, { error: typeError('entries', 'an array') })
        .min(1, entriesCount)
        .max(MAX_ENTRIES, entriesCount),
    },
    { error: objectError(MESSAGES.common.BODY_NOT_OBJECT) },
  );
}

export function buildHistoryQuerySchema(
  getMuscleGroupCodes: () => readonly string[],
) {
  const limitRange = MESSAGES.common.INT_RANGE('limit', 1, MAX_LIMIT);
  return z
    .strictObject({
      exercise: textField('exercise', {
        max: MAX_NAME_LENGTH,
        source: 'query',
      }).optional(),
      muscleGroup: buildMuscleGroupFilter(getMuscleGroupCodes),
      from: isoDateField('from').optional(),
      to: isoDateField('to').optional(),
      unit: unitField('query').optional(),
      limit: z.coerce
        .number({ error: limitRange })
        .int(limitRange)
        .min(1, limitRange)
        .max(MAX_LIMIT, limitRange)
        .default(20),
      cursor: z
        .string({ error: typeError('cursor', 'a string', 'query') })
        .min(1, MESSAGES.common.CURSOR_INVALID)
        .max(MAX_CURSOR_LENGTH, MESSAGES.common.CURSOR_INVALID)
        .optional(),
    })
    .refine(
      // Only compares real days; a malformed one already has its own error.
      (q) =>
        !q.from ||
        !q.to ||
        !isValidIsoDate(q.from) ||
        !isValidIsoDate(q.to) ||
        q.from <= q.to,
      { path: ['to'], message: MESSAGES.workouts.TO_BEFORE_FROM },
    );
}

/** The optional `Idempotency-Key` request header; other headers are ignored. */
export const idempotencyKeySchema = z.object({
  'idempotency-key': z
    .string({ error: MESSAGES.workouts.IDEMPOTENCY_KEY_FORMAT })
    .regex(/^[\x21-\x7E]{1,255}$/, MESSAGES.workouts.IDEMPOTENCY_KEY_FORMAT)
    .optional(),
});

export type LogWorkoutsBody = z.output<
  ReturnType<typeof buildLogWorkoutsSchema>
>;
export type HistoryQuery = z.output<ReturnType<typeof buildHistoryQuerySchema>>;
