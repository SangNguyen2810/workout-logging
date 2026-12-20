import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseUtcInstant, type IsoDate } from './dates.js';
import { ValidationError } from './errors.js';

export type CursorPosition = { performedAt: Date; id: number };

export type CursorFilters = {
  exercise?: string;
  muscleGroup?: string;
  from?: IsoDate;
  to?: IsoDate;
};

const cursorPayload = z.object({
  performedAt: z.string(),
  id: z.number().int().positive(),
  f: z.string(),
});

/**
 * A short hash of the filters a cursor was made for, so a cursor sent with other filters is rejected
 * instead of silently returning a wrong page. Key order and absent filters don't change it.
 */
export function cursorFilterKey(filters: CursorFilters): string {
  const present = Object.entries(filters)
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash('sha256')
    .update(JSON.stringify(Object.fromEntries(present)))
    .digest('hex')
    .slice(0, 16);
}

/** Opaque, URL-safe cursor for the keyset `(performed_at, id)`. */
export function encodeCursor(
  position: CursorPosition,
  filterKey: string,
): string {
  const payload = {
    performedAt: position.performedAt.toISOString(),
    id: position.id,
    f: filterKey,
  };
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

function invalid(message: string): ValidationError {
  return new ValidationError([
    { path: 'cursor', code: 'invalid_cursor', message },
  ]);
}

export function decodeCursor(
  cursor: string,
  filterKey: string,
): CursorPosition {
  let raw: unknown;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error('not base64url');
    raw = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalid('cursor is not valid');
  }
  const parsed = cursorPayload.safeParse(raw);
  const performedAt = parsed.success
    ? parseUtcInstant(parsed.data.performedAt)
    : null;
  if (!parsed.success || !performedAt) throw invalid('cursor is not valid');
  if (parsed.data.f !== filterKey)
    throw invalid('cursor does not match the current filters');
  return { performedAt, id: parsed.data.id };
}
