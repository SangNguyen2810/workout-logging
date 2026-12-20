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
