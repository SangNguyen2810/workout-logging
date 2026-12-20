import type { z } from 'zod';
import { ValidationError } from '../common/errors.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import {
  createUserSchema,
  updateUserSchema,
  userIdParamsSchema,
} from './users.schemas.js';

function issues(schema: z.ZodType, value: unknown) {
  try {
    new ZodValidationPipe(schema).transform(value, { type: 'body' });
  } catch (error) {
    if (error instanceof ValidationError) return error.details;
    throw error;
  }
  throw new Error('Expected a ValidationError');
}

describe('createUserSchema', () => {
  it('accepts an id alone and trims the name', () => {
    expect(createUserSchema.parse({ id: 'client-42' })).toEqual({
      id: 'client-42',
    });
    expect(
      createUserSchema.parse({
        id: 'c_1',
        name: '  Lan Nguyen ',
        timezone: 'Europe/London',
      }),
    ).toEqual({
      id: 'c_1',
      name: 'Lan Nguyen',
      timezone: 'Europe/London',
    });
  });

  it('requires an id of 1–64 letters, digits, _ or -', () => {
    expect(issues(createUserSchema, {})[0].path).toBe('id');
    expect(issues(createUserSchema, { id: 'bad id!' })[0].path).toBe('id');
    expect(issues(createUserSchema, { id: 'x'.repeat(65) })[0].path).toBe('id');
  });

  it('rejects an invalid timezone with a helpful message', () => {
    const [detail] = issues(createUserSchema, {
      id: 'u1',
      timezone: 'Mars/Base',
    });
    expect(detail).toMatchObject({
      path: 'timezone',
      message: 'Timezone must be a valid IANA name, e.g. Asia/Ho_Chi_Minh',
    });
    expect(
      issues(createUserSchema, { id: 'u1', timezone: '+07:00' })[0].path,
    ).toBe('timezone');
  });

  it('rejects a blank or overlong name', () => {
    expect(issues(createUserSchema, { id: 'u1', name: '   ' })[0].path).toBe(
      'name',
    );
    expect(
      issues(createUserSchema, { id: 'u1', name: 'x'.repeat(101) })[0].path,
    ).toBe('name');
  });

  it('rejects unknown keys', () => {
    expect(
      issues(createUserSchema, { id: 'u1', role: 'admin' })[0],
    ).toMatchObject({
      path: 'role',
      code: 'unrecognized_keys',
    });
  });
});

describe('updateUserSchema', () => {
  it('accepts name and/or timezone', () => {
    expect(updateUserSchema.parse({ timezone: 'Europe/London' })).toEqual({
      timezone: 'Europe/London',
    });
    expect(updateUserSchema.parse({ name: 'Lan' })).toEqual({ name: 'Lan' });
  });

  it('requires at least one field', () => {
    expect(issues(updateUserSchema, {})[0].path).toBe('');
  });

  it('does not allow changing the id', () => {
    expect(issues(updateUserSchema, { id: 'other' })[0]).toMatchObject({
      path: 'id',
      code: 'unrecognized_keys',
    });
  });
});

describe('userIdParamsSchema', () => {
  it('reports a bad user id at path userId', () => {
    expect(issues(userIdParamsSchema, { userId: 'bad id!' })[0].path).toBe(
      'userId',
    );
  });
});
