// Local days are `YYYY-MM-DD` strings. Day arithmetic parses them as UTC midnight, so the server's own
// timezone never matters; converting instants to local days always names the user's timezone.

export type IsoDate = string;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Strict UTC instant: `YYYY-MM-DDTHH:mm:ss[.SSS]Z` with real clock values; offsets are rejected. */
export const UTC_INSTANT_RE =
  /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,3})?Z$/;

function toUtcDate(d: IsoDate): Date {
  const [, y, m, day] = ISO_DATE_RE.exec(d) ?? [];
  return new Date(Date.UTC(Number(y), Number(m) - 1, Number(day)));
}

function fromUtcDate(date: Date): IsoDate {
  return date.toISOString().slice(0, 10);
}

export function isValidIsoDate(s: string): boolean {
  const match = ISO_DATE_RE.exec(s);
  if (!match) return false;
  const date = toUtcDate(s);
  return (
    date.getUTCFullYear() === Number(match[1]) &&
    date.getUTCMonth() === Number(match[2]) - 1 &&
    date.getUTCDate() === Number(match[3])
  );
}

export function addDays(d: IsoDate, n: number): IsoDate {
  const date = toUtcDate(d);
  date.setUTCDate(date.getUTCDate() + n);
  return fromUtcDate(date);
}

export function startOfMonth(d: IsoDate): IsoDate {
  return `${d.slice(0, 7)}-01`;
}

export function endOfMonth(d: IsoDate): IsoDate {
  const date = toUtcDate(startOfMonth(d));
  // Day 0 of the next month is the last day of this one.
  return fromUtcDate(
    new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)),
  );
}

export function startOfPreviousMonth(d: IsoDate): IsoDate {
  return startOfMonth(endOfPreviousMonth(d));
}

export function endOfPreviousMonth(d: IsoDate): IsoDate {
  return addDays(startOfMonth(d), -1);
}

/**
 * True for IANA timezone names. Raw offsets such as `+07:00` are rejected even though `Intl` accepts
 * them: Postgres reads offset strings in `AT TIME ZONE` with the POSIX sign, so `+07:00` would mean UTC-7.
 */
export function isValidTimeZone(tz: string): boolean {
  if (!/^[A-Za-z]/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const localDateFormats = new Map<string, Intl.DateTimeFormat>();

/** The local day an instant falls on in the given timezone. */
export function localDate(instant: Date, timeZone: string): IsoDate {
  let format = localDateFormats.get(timeZone);
  if (!format) {
    // en-CA formats dates as YYYY-MM-DD.
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    localDateFormats.set(timeZone, format);
  }
  return format.format(instant);
}

/** Parses a strict UTC instant, or returns null for anything else (offsets, impossible days, day-only values). */
export function parseUtcInstant(s: string): Date | null {
  const match = UTC_INSTANT_RE.exec(s);
  if (!match || !isValidIsoDate(match[1])) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : new Date(ms);
}
