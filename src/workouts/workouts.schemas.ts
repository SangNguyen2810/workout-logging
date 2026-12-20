import { z } from 'zod';
import { isValidIsoDate, parseUtcInstant } from '../common/dates.js';
import { buildMuscleGroupFilter } from '../exercises/muscle-group-filter.js';
import { toKg } from '../units/unit-converter.js';
import { UNIT_CODES } from '../units/units.registry.js';

const EARLIEST_PERFORMED_AT = new Date('2000-01-01T00:00:00Z');
const FUTURE_TOLERANCE_MS = 5 * 60_000;
const MAX_WEIGHT_KG = 1000;

const UTC_MESSAGE =
  'performedAt must be a UTC timestamp like 2026-12-16T23:00:00Z';

export const unitSchema = z.enum(UNIT_CODES, {
  error: `Unit must be one of: ${UNIT_CODES.join(', ')}`,
});

export const isoDateSchema = z
  .string()
  .refine(isValidIsoDate, 'Must be a date like 2026-12-17');

/** Request schema for bulk logging. `now` bounds `performedAt`, so it is built per request. */
export function buildLogWorkoutsSchema(now: Date) {
  const latest = new Date(now.getTime() + FUTURE_TOLERANCE_MS);

  const performedAt = z
    .string({ error: UTC_MESSAGE })
    .transform((value, ctx) => {
      const instant = parseUtcInstant(value);
      if (!instant) {
        ctx.addIssue({ code: 'custom', message: UTC_MESSAGE });
        return z.NEVER;
      }
      if (instant < EARLIEST_PERFORMED_AT) {
        ctx.addIssue({
          code: 'custom',
          message: 'performedAt must be on or after 2000-01-01',
        });
        return z.NEVER;
      }
      if (instant > latest) {
        ctx.addIssue({
          code: 'custom',
          message: 'performedAt cannot be in the future',
        });
        return z.NEVER;
      }
      return instant;
    });

  const set = z
    .strictObject({
      reps: z.number().int().min(1).max(1000),
      weight: z.number().min(0),
      unit: unitSchema,
    })
    .superRefine((s, ctx) => {
      if (toKg(s.weight, s.unit) > MAX_WEIGHT_KG) {
        ctx.addIssue({
          code: 'too_big',
          origin: 'number',
          maximum: MAX_WEIGHT_KG,
          inclusive: true,
          path: ['weight'],
          message: `Weight must be at most ${MAX_WEIGHT_KG} kg or the same in another unit`,
        });
      }
    });

  const entry = z.strictObject({
    performedAt,
    exerciseName: z.string().trim().min(1).max(100),
    sets: z.array(set).min(1).max(50),
  });

  return z.strictObject({ entries: z.array(entry).min(1).max(100) });
}

export function buildHistoryQuerySchema(
  getMuscleGroupCodes: () => readonly string[],
) {
  return z
    .strictObject({
      exercise: z.string().trim().min(1).max(100).optional(),
      muscleGroup: buildMuscleGroupFilter(getMuscleGroupCodes),
      from: isoDateSchema.optional(),
      to: isoDateSchema.optional(),
      unit: unitSchema.optional(),
      limit: z.coerce.number().int().min(1).max(100).default(20),
      cursor: z.string().min(1).max(500).optional(),
    })
    .refine((q) => !q.from || !q.to || q.from <= q.to, {
      path: ['to'],
      message: 'to must be on or after from',
    });
}

/** The optional `Idempotency-Key` request header; other headers are ignored. */
export const idempotencyKeySchema = z.object({
  'idempotency-key': z
    .string()
    .regex(
      /^[\x21-\x7E]{1,255}$/,
      'Idempotency-Key must be 1–255 visible ASCII characters',
    )
    .optional(),
});

export type LogWorkoutsBody = z.output<
  ReturnType<typeof buildLogWorkoutsSchema>
>;
export type HistoryQuery = z.output<ReturnType<typeof buildHistoryQuerySchema>>;
