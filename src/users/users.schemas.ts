import { z } from 'zod';
import { isValidTimeZone } from '../common/dates.js';

export const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const userId = z
  .string()
  .regex(USER_ID_RE, 'User id must be 1–64 letters, digits, _ or -');

/** Path parameters of every `/users/:userId/...` route. */
export const userIdParamsSchema = z.strictObject({ userId });

const name = z.string().trim().min(1).max(100);
const timezone = z
  .string()
  .refine(
    isValidTimeZone,
    'Timezone must be a valid IANA name, e.g. Asia/Ho_Chi_Minh',
  );

export const createUserSchema = z.strictObject({
  id: userId,
  name: name.optional(),
  timezone: timezone.optional(),
});

export const updateUserSchema = z
  .strictObject({ name: name.optional(), timezone: timezone.optional() })
  .refine(
    (body) => body.name !== undefined || body.timezone !== undefined,
    'Provide name or timezone to update',
  );

export type CreateUserBody = z.output<typeof createUserSchema>;
export type UpdateUserBody = z.output<typeof updateUserSchema>;
