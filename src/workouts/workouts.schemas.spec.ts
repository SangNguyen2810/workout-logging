import type { z } from 'zod';
import { ValidationError } from '../common/errors.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import {
  buildHistoryQuerySchema,
  buildLogWorkoutsSchema,
  idempotencyKeySchema,
} from './workouts.schemas.js';

const NOW = new Date('2026-12-17T05:00:00Z');
const minutesFromNow = (m: number) =>
  new Date(NOW.getTime() + m * 60_000).toISOString();

function details(schema: z.ZodType, value: unknown) {
  try {
    new ZodValidationPipe(schema).transform(value, { type: 'body' });
  } catch (error) {
    if (error instanceof ValidationError) return error.details;
    throw error;
  }
  throw new Error('Expected a ValidationError');
}

const logSchema = buildLogWorkoutsSchema(NOW);
const set = { reps: 5, weight: 100, unit: 'kg' };
const entry = {
  performedAt: '2026-12-16T23:00:00Z',
  exerciseName: 'Bench Press',
  sets: [set],
};
const withEntry = (overrides: Record<string, unknown>) => ({
  entries: [{ ...entry, ...overrides }],
});
const withSet = (overrides: Record<string, unknown>) =>
  withEntry({ sets: [{ ...set, ...overrides }] });

describe('buildLogWorkoutsSchema', () => {
  it('parses a valid body with mixed units, turning performedAt into a Date', () => {
    const body = logSchema.parse({
      entries: [
        {
          ...entry,
          exerciseName: '  Bench Press ',
          sets: [set, { reps: 8, weight: 185, unit: 'lb' }],
        },
      ],
    });
    expect(body.entries[0].performedAt).toEqual(
      new Date('2026-12-16T23:00:00Z'),
    );
    expect(body.entries[0].exerciseName).toBe('Bench Press');
    expect(body.entries[0].sets[1]).toEqual({
      reps: 8,
      weight: 185,
      unit: 'lb',
    });
  });

  it('accepts a performedAt up to 5 minutes ahead and bodyweight sets', () => {
    expect(() =>
      logSchema.parse(withEntry({ performedAt: minutesFromNow(4) })),
    ).not.toThrow();
    expect(() => logSchema.parse(withSet({ weight: 0 }))).not.toThrow();
    expect(() => logSchema.parse(withSet({ weight: 1000 }))).not.toThrow();
  });

  it.each([
    ['no entries', { entries: [] }, 'entries', 'too_small'],
    [
      'more than 100 entries',
      { entries: Array.from({ length: 101 }, () => entry) },
      'entries',
      'too_big',
    ],
    [
      'null performedAt',
      withEntry({ performedAt: null }),
      'entries[0].performedAt',
      undefined,
    ],
    [
      'impossible day',
      withEntry({ performedAt: '2026-02-30T10:00:00Z' }),
      'entries[0].performedAt',
      undefined,
    ],
    [
      'offset timestamp',
      withEntry({ performedAt: '2026-12-17T06:00:00+07:00' }),
      'entries[0].performedAt',
      undefined,
    ],
    [
      'day only',
      withEntry({ performedAt: '2026-12-17' }),
      'entries[0].performedAt',
      undefined,
    ],
    [
      '6 minutes ahead',
      withEntry({ performedAt: minutesFromNow(6) }),
      'entries[0].performedAt',
      undefined,
    ],
    [
      'before 2000',
      withEntry({ performedAt: '1999-12-31T23:59:59Z' }),
      'entries[0].performedAt',
      undefined,
    ],
    ['no sets', withEntry({ sets: [] }), 'entries[0].sets', 'too_small'],
    [
      'more than 50 sets',
      withEntry({ sets: Array.from({ length: 51 }, () => set) }),
      'entries[0].sets',
      'too_big',
    ],
    [
      'negative reps',
      withSet({ reps: -1 }),
      'entries[0].sets[0].reps',
      undefined,
    ],
    ['zero reps', withSet({ reps: 0 }), 'entries[0].sets[0].reps', undefined],
    [
      'fractional reps',
      withSet({ reps: 2.5 }),
      'entries[0].sets[0].reps',
      undefined,
    ],
    [
      'over 1000 reps',
      withSet({ reps: 1001 }),
      'entries[0].sets[0].reps',
      undefined,
    ],
    [
      'negative weight',
      withSet({ weight: -5 }),
      'entries[0].sets[0].weight',
      undefined,
    ],
    [
      'weight as a string',
      withSet({ weight: '100' }),
      'entries[0].sets[0].weight',
      undefined,
    ],
    [
      'over 1000 kg-equivalent',
      withSet({ weight: 2500, unit: 'lb' }),
      'entries[0].sets[0].weight',
      undefined,
    ],
    [
      'blank exercise name',
      withEntry({ exerciseName: '   ' }),
      'entries[0].exerciseName',
      undefined,
    ],
    [
      'overlong exercise name',
      withEntry({ exerciseName: 'x'.repeat(101) }),
      'entries[0].exerciseName',
      undefined,
    ],
    ['extra key', { entries: [entry], foo: 1 }, 'foo', 'unrecognized_keys'],
    [
      'extra key on a set',
      withSet({ rpe: 8 }),
      'entries[0].sets[0].rpe',
      'unrecognized_keys',
    ],
  ])('rejects %s', (_name, body, path, code) => {
    const [detail] = details(logSchema, body);
    expect(detail.path).toBe(path);
    if (code) expect(detail.code).toBe(code);
  });

  it('explains performedAt problems', () => {
    expect(
      details(
        logSchema,
        withEntry({ performedAt: '2026-12-17T06:00:00+07:00' }),
      )[0].message,
    ).toBe('performedAt must be a UTC timestamp like 2026-12-16T23:00:00Z');
    expect(
      details(logSchema, withEntry({ performedAt: null }))[0].message,
    ).toBe('performedAt must be a UTC timestamp like 2026-12-16T23:00:00Z');
    expect(
      details(logSchema, withEntry({ performedAt: '1999-12-31T23:59:59Z' }))[0]
        .message,
    ).toBe('performedAt must be on or after 2000-01-01');
    expect(
      details(logSchema, withEntry({ performedAt: minutesFromNow(6) }))[0]
        .message,
    ).toBe('performedAt cannot be in the future');
  });

  it('lists the valid units for an unsupported one', () => {
    const [detail] = details(logSchema, withSet({ unit: 'stone' }));
    expect(detail).toMatchObject({
      path: 'entries[0].sets[0].unit',
      message: 'Unit must be one of: kg, lb',
    });
  });

  it('reports every invalid field across entries at once', () => {
    const body = {
      entries: [entry, { ...entry, sets: [] }, { ...entry, exerciseName: '' }],
    };
    expect(details(logSchema, body).map((d) => d.path)).toEqual([
      'entries[1].sets',
      'entries[2].exerciseName',
    ]);
  });
});

describe('buildHistoryQuerySchema', () => {
  const schema = buildHistoryQuerySchema(() => ['chest', 'back']);

  it('defaults limit to 20 and coerces it from the query string', () => {
    expect(schema.parse({})).toEqual({ limit: 20 });
    expect(schema.parse({ limit: '50' }).limit).toBe(50);
  });

  it('accepts every filter', () => {
    expect(
      schema.parse({
        exercise: ' bench ',
        muscleGroup: 'chest',
        from: '2026-12-01',
        to: '2026-12-01',
        unit: 'lb',
        cursor: 'abc',
      }),
    ).toEqual({
      exercise: 'bench',
      muscleGroup: 'chest',
      from: '2026-12-01',
      to: '2026-12-01',
      unit: 'lb',
      cursor: 'abc',
      limit: 20,
    });
  });

  it.each([
    ['from after to', { from: '2026-12-10', to: '2026-12-01' }, 'to'],
    ['limit 0', { limit: '0' }, 'limit'],
    ['limit 101', { limit: '101' }, 'limit'],
    ['non-numeric limit', { limit: 'ten' }, 'limit'],
    ['impossible day', { from: '2026-02-30' }, 'from'],
    ['badly formed day', { to: '2026-2-3' }, 'to'],
    ['unknown unit', { unit: 'stone' }, 'unit'],
    ['blank exercise', { exercise: '  ' }, 'exercise'],
    ['repeated parameter', { exercise: ['a', 'b'] }, 'exercise'],
    ['unknown parameter', { page: '2' }, 'page'],
  ])('rejects %s', (_name, query, path) => {
    expect(details(schema, query)[0].path).toBe(path);
  });

  it('rejects an unknown muscle group with the valid codes, sorted', () => {
    expect(details(schema, { muscleGroup: 'chst' })[0]).toMatchObject({
      path: 'muscleGroup',
      message: 'muscleGroup must be one of: back, chest',
    });
  });
});

describe('idempotencyKeySchema', () => {
  it('accepts a missing key or 1–255 visible ASCII characters', () => {
    expect(idempotencyKeySchema.parse({})).toEqual({});
    expect(
      idempotencyKeySchema.parse({ 'idempotency-key': 'k-1:abc' }),
    ).toEqual({ 'idempotency-key': 'k-1:abc' });
    expect(
      idempotencyKeySchema.parse({
        'idempotency-key': 'x'.repeat(255),
        host: 'h',
      }),
    ).toEqual({
      'idempotency-key': 'x'.repeat(255),
    });
  });

  it.each([
    ['empty', ''],
    ['256 characters', 'x'.repeat(256)],
    ['a space', 'a b'],
    ['non-ASCII', 'clé'],
  ])('rejects a key that is %s', (_name, key) => {
    expect(
      details(idempotencyKeySchema, { 'idempotency-key': key })[0].path,
    ).toBe('idempotency-key');
  });
});
