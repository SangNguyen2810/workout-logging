import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { IsoDate } from '../common/dates.js';

// Local days become constant UTC bounds computed in SQL from the user's timezone, so comparisons
// stay on the performed_at indexes and DST is handled by Postgres.

/** `column` is on or after local midnight starting `day`. */
export function onOrAfterLocalDay(
  column: AnyColumn,
  day: IsoDate,
  timeZone: string,
): SQL {
  return sql`${column} >= (${day}::timestamp AT TIME ZONE ${timeZone})`;
}

/** `column` is before local midnight ending `day` (so `day` itself is included). */
export function onOrBeforeLocalDay(
  column: AnyColumn,
  day: IsoDate,
  timeZone: string,
): SQL {
  return sql`${column} < ((${day}::date + 1)::timestamp AT TIME ZONE ${timeZone})`;
}
