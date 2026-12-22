import { z } from 'zod';
import { UNIT_CODES } from '../units/units.registry.js';
import { MESSAGES } from './api-messages.js';
import { isValidIsoDate } from './dates.js';

/** Where a field comes from. A query parameter repeated in the URL arrives as an array. */
export type FieldSource = 'body' | 'query';

/**
 * Message for a value of the wrong type: missing, repeated in the query string, or of another type.
 * `expected` reads after "must be", e.g. "a string".
 */
export function typeError(
  field: string,
  expected: string,
  source: FieldSource = 'body',
) {
  return (issue: { input?: unknown }): string => {
    if (issue.input === undefined) return MESSAGES.common.REQUIRED(field);
    if (source === 'query' && Array.isArray(issue.input))
      return MESSAGES.common.REPEATED(field);
    return MESSAGES.common.WRONG_TYPE(field, expected);
  };
}

/** Message for an object that arrived as something else; other issues keep their own messages. */
export function objectError(message: string) {
  return (issue: { code?: string }): string | undefined =>
    issue.code === 'invalid_type' ? message : undefined;
}

// Control characters include NUL, which Postgres text columns cannot store.
const CONTROL_CHARACTER = /\p{Cc}/u;
// Anything but whitespace, control and format characters (zero-width space, joiners, BOM).
const VISIBLE_CHARACTER = /[^\s\p{Cc}\p{Cf}]/u;
// A high surrogate not followed by a low one, or a low surrogate not preceded by a high one.
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** False for control characters and lone UTF-16 surrogates. */
export function isSafeText(value: string): boolean {
  return !LONE_SURROGATE.test(value) && !CONTROL_CHARACTER.test(value);
}

export function hasVisibleCharacter(value: string): boolean {
  return VISIBLE_CHARACTER.test(value);
}

/**
 * A trimmed, non-blank text field of at most `max` characters, with no control characters or invalid
 * Unicode, and at least one visible character.
 */
export function textField(
  field: string,
  { max, source = 'body' }: { max: number; source?: FieldSource },
) {
  return z
    .string({ error: typeError(field, 'a string', source) })
    .trim()
    .min(1, MESSAGES.common.BLANK(field))
    .max(max, MESSAGES.common.TOO_LONG(field, max))
    .superRefine((value, ctx) => {
      if (!isSafeText(value)) {
        ctx.addIssue({
          code: 'custom',
          message: MESSAGES.common.INVALID_CHARACTERS(field),
        });
      } else if (value.length > 0 && !hasVisibleCharacter(value)) {
        // An empty value already failed `min(1)`.
        ctx.addIssue({ code: 'custom', message: MESSAGES.common.BLANK(field) });
      }
    });
}

/** A unit from the registry. */
export function unitField(source: FieldSource = 'body') {
  return z.enum(UNIT_CODES, {
    error: (issue) => {
      if (issue.input === undefined) return MESSAGES.common.REQUIRED('unit');
      if (source === 'query' && Array.isArray(issue.input))
        return MESSAGES.common.REPEATED('unit');
      return MESSAGES.common.UNIT_INVALID(UNIT_CODES);
    },
  });
}

/** A local `YYYY-MM-DD` day given as a query parameter. */
export function isoDateField(field: string) {
  return z
    .string({ error: typeError(field, 'a string', 'query') })
    .refine(isValidIsoDate, MESSAGES.common.DATE_FORMAT(field));
}
