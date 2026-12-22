import { ValidationError } from '../common/errors.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { prQuerySchema } from './personal-records.schemas.js';

function details(value: unknown) {
  try {
    new ZodValidationPipe(prQuerySchema).transform(value, { type: 'query' });
  } catch (error) {
    if (error instanceof ValidationError) return error.details;
    throw error;
  }
  throw new Error('Expected a ValidationError');
}

describe('prQuerySchema', () => {
  it('requires only the exercise and defaults the unit to the base unit', () => {
    expect(prQuerySchema.parse({ exercise: ' bench press ' })).toEqual({
      exercise: 'bench press',
      unit: 'kg',
    });
  });

  it('accepts a range alone, or with a comparison range', () => {
    expect(() =>
      prQuerySchema.parse({
        exercise: 'x',
        from: '2026-01-01',
        to: '2026-06-30',
      }),
    ).not.toThrow();
    expect(() =>
      prQuerySchema.parse({
        exercise: 'x',
        unit: 'lb',
        from: '2026-07-01',
        to: '2026-12-31',
        compareFrom: '2026-01-01',
        compareTo: '2026-06-30',
      }),
    ).not.toThrow();
  });

  it.each([
    ['missing exercise', {}, 'exercise'],
    ['unsupported unit', { exercise: 'x', unit: 'stone' }, 'unit'],
    ['from without to', { exercise: 'x', from: '2026-12-01' }, 'to'],
    ['to without from', { exercise: 'x', to: '2026-12-01' }, 'from'],
    [
      'from after to',
      { exercise: 'x', from: '2026-12-10', to: '2026-12-01' },
      'to',
    ],
    [
      'compareFrom without compareTo',
      {
        exercise: 'x',
        from: '2026-12-01',
        to: '2026-12-10',
        compareFrom: '2026-11-01',
      },
      'compareTo',
    ],
    [
      'comparison without a range',
      { exercise: 'x', compareFrom: '2026-11-01', compareTo: '2026-11-30' },
      'compareFrom',
    ],
    [
      'compareFrom after compareTo',
      {
        exercise: 'x',
        from: '2026-12-01',
        to: '2026-12-10',
        compareFrom: '2026-11-30',
        compareTo: '2026-11-01',
      },
      'compareTo',
    ],
    [
      'impossible day',
      { exercise: 'x', from: '2026-02-30', to: '2026-03-01' },
      'from',
    ],
    ['unknown parameter', { exercise: 'x', period: 'month' }, 'period'],
  ])('rejects %s', (_name, query, path) => {
    expect(details(query).map((d) => d.path)).toContain(path);
  });
});

describe('prQuerySchema messages', () => {
  it.each([
    ['a missing exercise', {}, 'exercise', 'exercise is required'],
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
      'from without to',
      { exercise: 'x', from: '2026-12-01' },
      'to',
      'from and to must be given together',
    ],
    [
      'from after to',
      { exercise: 'x', from: '2026-12-10', to: '2026-12-01' },
      'to',
      'to must be on or after from',
    ],
    [
      'a comparison without a range',
      { exercise: 'x', compareFrom: '2026-11-01', compareTo: '2026-11-30' },
      'compareFrom',
      'compareFrom and compareTo can only be given with from and to',
    ],
  ])('explains %s', (_name, query, path, message) => {
    expect(details(query)).toEqual([
      expect.objectContaining({ path, message }),
    ]);
  });

  it('reports only the malformed day, not a false range error', () => {
    expect(details({ exercise: 'x', from: 'x', to: '2026-01-01' })).toEqual([
      expect.objectContaining({
        path: 'from',
        message: 'from must be a date like 2026-12-17',
      }),
    ]);
    expect(
      details({
        exercise: 'x',
        from: '2026-12-01',
        to: '2026-12-10',
        compareFrom: 'x',
        compareTo: '2026-11-01',
      }),
    ).toEqual([expect.objectContaining({ path: 'compareFrom' })]);
  });
});
