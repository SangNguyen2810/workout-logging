import type { ArgumentMetadata } from '@nestjs/common';
import { z } from 'zod';
import { ValidationError } from './errors.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

const meta: ArgumentMetadata = { type: 'body' };

function errorOf(pipe: ZodValidationPipe, value: unknown): ValidationError {
  try {
    pipe.transform(value, meta);
  } catch (error) {
    if (error instanceof ValidationError) return error;
    throw error;
  }
  throw new Error('Expected a ValidationError');
}

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(
    z.strictObject({
      entries: z.array(
        z.object({ sets: z.array(z.object({ weight: z.number().min(0) })) }),
      ),
    }),
  );

  it('returns the parsed value', () => {
    expect(
      pipe.transform({ entries: [{ sets: [{ weight: 5 }] }] }, meta),
    ).toEqual({ entries: [{ sets: [{ weight: 5 }] }] });
  });

  it('formats nested paths with array indexes in brackets', () => {
    const error = errorOf(pipe, { entries: [{ sets: [{ weight: -1 }] }] });
    expect(error.details[0]).toMatchObject({
      path: 'entries[0].sets[0].weight',
      code: 'too_small',
    });
    expect(error.message).toBe('Request validation failed');
    expect(error.statusCode).toBe(400);
  });

  it('reports one detail per unrecognized key, at that key', () => {
    const error = errorOf(pipe, { entries: [], foo: 1, bar: 2 });
    expect(error.details).toEqual([
      expect.objectContaining({ path: 'foo', code: 'unrecognized_keys' }),
      expect.objectContaining({ path: 'bar', code: 'unrecognized_keys' }),
    ]);
  });

  it('uses an empty path for errors about the whole value', () => {
    const error = errorOf(pipe, 'not an object');
    expect(error.details[0].path).toBe('');
  });
});
