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

describe('log workouts messages', () => {
  it.each([
    [
      'a body that is not an object',
      [],
      '',
      'Request body must be a JSON object',
    ],
    ['a missing body', undefined, '', 'Request body must be a JSON object'],
    ['missing entries', {}, 'entries', 'entries is required'],
    [
      'entries that are not an array',
      { entries: {} },
      'entries',
      'entries must be an array',
    ],
    ['no entries', { entries: [] }, 'entries', 'entries must have 1–100 items'],
    [
      'an entry that is not an object',
      { entries: [1] },
      'entries[0]',
      'Each entry must be an object',
    ],
    [
      'a missing performedAt',
      withEntry({ performedAt: undefined }),
      'entries[0].performedAt',
      'performedAt is required',
    ],
    [
      'a missing exerciseName',
      withEntry({ exerciseName: undefined }),
      'entries[0].exerciseName',
      'exerciseName is required',
    ],
    [
      'a numeric exerciseName',
      withEntry({ exerciseName: 7 }),
      'entries[0].exerciseName',
      'exerciseName must be a string',
    ],
    [
      'a zero-width exerciseName',
      withEntry({ exerciseName: '\u200B' }),
      'entries[0].exerciseName',
      'exerciseName must not be blank',
    ],
    [
      'a NUL in exerciseName',
      withEntry({ exerciseName: 'Sq\u0000uat' }),
      'entries[0].exerciseName',
      'exerciseName must not contain control characters or invalid Unicode',
    ],
    [
      'an overlong exerciseName',
      withEntry({ exerciseName: 'x'.repeat(101) }),
      'entries[0].exerciseName',
      'exerciseName must be at most 100 characters',
    ],
    [
      'missing sets',
      withEntry({ sets: undefined }),
      'entries[0].sets',
      'sets is required',
    ],
    [
      'more than 50 sets',
      withEntry({ sets: Array.from({ length: 51 }, () => set) }),
      'entries[0].sets',
      'sets must have 1–50 items',
    ],
    [
      'a set that is not an object',
      withEntry({ sets: ['x'] }),
      'entries[0].sets[0]',
      'Each set must be an object',
    ],
    [
      'missing reps',
      withSet({ reps: undefined }),
      'entries[0].sets[0].reps',
      'reps is required',
    ],
    [
      'fractional reps',
      withSet({ reps: 2.5 }),
      'entries[0].sets[0].reps',
      'reps must be a whole number from 1 to 1000',
    ],
    [
      'zero reps',
      withSet({ reps: 0 }),
      'entries[0].sets[0].reps',
      'reps must be a whole number from 1 to 1000',
    ],
    [
      'reps as a string',
      withSet({ reps: '5' }),
      'entries[0].sets[0].reps',
      'reps must be a whole number',
    ],
    [
      'missing weight',
      withSet({ weight: undefined }),
      'entries[0].sets[0].weight',
      'weight is required',
    ],
    [
      'negative weight',
      withSet({ weight: -5 }),
      'entries[0].sets[0].weight',
      'weight must be 0 or more',
    ],
    [
      'weight as a string',
      withSet({ weight: '100' }),
      'entries[0].sets[0].weight',
      'weight must be a number',
    ],
    [
      'infinite weight',
      withSet({ weight: Infinity }),
      'entries[0].sets[0].weight',
      'weight must be a number',
    ],
    [
      'weight with 2 decimals',
      withSet({ weight: 102.25 }),
      'entries[0].sets[0].weight',
      'weight must have at most 1 decimal place',
    ],
    [
      'a missing unit',
      withSet({ unit: undefined }),
      'entries[0].sets[0].unit',
      'unit is required',
    ],
  ])('explains %s', (_name, body, path, message) => {
    expect(details(logSchema, body)).toEqual([
      expect.objectContaining({ path, message }),
    ]);
  });

  it('accepts weights with up to 1 decimal, despite float noise', () => {
    for (const weight of [0, 100, 2.5, 102.5, 0.1 + 0.2, 0.7 * 3])
      expect(() => logSchema.parse(withSet({ weight }))).not.toThrow();
  });
});

describe('history query messages', () => {
  const schema = buildHistoryQuerySchema(() => ['chest', 'back']);

  it.each([
    [
      'a blank exercise',
      { exercise: ' ' },
      'exercise',
      'exercise must not be blank',
    ],
    [
      'an overlong exercise',
      { exercise: 'x'.repeat(101) },
      'exercise',
      'exercise must be at most 100 characters',
    ],
    [
      'a NUL in exercise',
      { exercise: 'a\u0000b' },
      'exercise',
      'exercise must not contain control characters or invalid Unicode',
    ],
    [
      'a repeated exercise',
      { exercise: ['a', 'b'] },
      'exercise',
      'exercise must be given only once',
    ],
    [
      'a repeated muscleGroup',
      { muscleGroup: ['chest', 'back'] },
      'muscleGroup',
      'muscleGroup must be given only once',
    ],
    [
      'a repeated unit',
      { unit: ['kg', 'lb'] },
      'unit',
      'unit must be given only once',
    ],
    [
      'limit 0',
      { limit: '0' },
      'limit',
      'limit must be a whole number from 1 to 100',
    ],
    [
      'a fractional limit',
      { limit: '2.5' },
      'limit',
      'limit must be a whole number from 1 to 100',
    ],
    [
      'a non-numeric limit',
      { limit: 'ten' },
      'limit',
      'limit must be a whole number from 1 to 100',
    ],
    ['an empty cursor', { cursor: '' }, 'cursor', 'cursor is not valid'],
    [
      'an overlong cursor',
      { cursor: 'x'.repeat(501) },
      'cursor',
      'cursor is not valid',
    ],
    [
      'a malformed from',
      { from: '2026-2-3' },
      'from',
      'from must be a date like 2026-12-17',
    ],
    [
      'from after to',
      { from: '2026-12-10', to: '2026-12-01' },
      'to',
      'to must be on or after from',
    ],
  ])('explains %s', (_name, query, path, message) => {
    expect(details(schema, query)).toEqual([
      expect.objectContaining({ path, message }),
    ]);
  });

  it('reports only the malformed day, not a false range error', () => {
    expect(details(schema, { from: 'x', to: '2026-01-01' })).toEqual([
      expect.objectContaining({ path: 'from' }),
    ]);
    expect(details(schema, { from: '2026-12-01', to: '2026-1-1' })).toEqual([
      expect.objectContaining({ path: 'to' }),
    ]);
  });
});
