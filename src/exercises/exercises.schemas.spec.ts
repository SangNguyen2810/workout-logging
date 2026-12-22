import { ValidationError } from '../common/errors.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { buildListExercisesQuerySchema } from './exercises.schemas.js';

const schema = buildListExercisesQuerySchema(() => ['chest', 'back']);

function details(value: unknown) {
  try {
    new ZodValidationPipe(schema).transform(value, { type: 'query' });
  } catch (error) {
    if (error instanceof ValidationError) return error.details;
    throw error;
  }
  throw new Error('Expected a ValidationError');
}

describe('buildListExercisesQuerySchema', () => {
  it('accepts no filters, or a trimmed search and a known muscle group', () => {
    expect(schema.parse({})).toEqual({});
    expect(schema.parse({ search: ' bench ', muscleGroup: 'chest' })).toEqual({
      search: 'bench',
      muscleGroup: 'chest',
    });
  });

  it.each([
    ['a blank search', { search: ' ' }, 'search', 'search must not be blank'],
    [
      'an overlong search',
      { search: 'x'.repeat(101) },
      'search',
      'search must be at most 100 characters',
    ],
    [
      'a NUL in search',
      { search: 'a\u0000b' },
      'search',
      'search must not contain control characters or invalid Unicode',
    ],
    [
      'a repeated search',
      { search: ['a', 'b'] },
      'search',
      'search must be given only once',
    ],
    [
      'an unknown muscle group',
      { muscleGroup: 'x' },
      'muscleGroup',
      'muscleGroup must be one of: back, chest',
    ],
    [
      'a repeated muscle group',
      { muscleGroup: ['chest', 'back'] },
      'muscleGroup',
      'muscleGroup must be given only once',
    ],
    ['an unknown parameter', { foo: '1' }, 'foo', 'Unrecognized key: foo'],
  ])('explains %s', (_name, query, path, message) => {
    expect(details(query)).toEqual([
      expect.objectContaining({ path, message }),
    ]);
  });
});
