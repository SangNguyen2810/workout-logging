import { z } from 'zod';
import { MESSAGES } from '../common/api-messages.js';
import { isValidTimeZone } from '../common/dates.js';
import { objectError, textField, typeError } from '../common/fields.js';

export const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const userId = (field: string) =>
  z
    .string({ error: typeError(field, 'a string') })
    .regex(USER_ID_RE, MESSAGES.users.ID_FORMAT);

/** Path parameters of every `/users/:userId/...` route. */
export const userIdParamsSchema = z.strictObject({ userId: userId('userId') });

const name = textField('name', { max: 100 });
const timezone = z
  .string({ error: typeError('timezone', 'a string') })
  .refine(isValidTimeZone, MESSAGES.users.TIMEZONE_FORMAT);

const bodyError = { error: objectError(MESSAGES.common.BODY_NOT_OBJECT) };

export const createUserSchema = z.strictObject(
  {
    id: userId('id'),
    name: name.optional(),
    timezone: timezone.optional(),
  },
  bodyError,
);

export const updateUserSchema = z
  .strictObject(
    { name: name.optional(), timezone: timezone.optional() },
    bodyError,
  )
  .refine(
    (body) => body.name !== undefined || body.timezone !== undefined,
    MESSAGES.users.UPDATE_NEEDS_FIELD,
  );

export type CreateUserBody = z.output<typeof createUserSchema>;
export type UpdateUserBody = z.output<typeof updateUserSchema>;
