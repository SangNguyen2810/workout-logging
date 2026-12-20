import {
  addDays,
  endOfMonth,
  endOfPreviousMonth,
  isValidIsoDate,
  isValidTimeZone,
  localDate,
  parseUtcInstant,
  startOfMonth,
  startOfPreviousMonth,
} from './dates.js';

describe('isValidIsoDate', () => {
  it('accepts real calendar days', () => {
    expect(isValidIsoDate('2026-12-17')).toBe(true);
    expect(isValidIsoDate('2028-02-29')).toBe(true);
  });

  it('rejects impossible or badly formed days', () => {
    for (const bad of [
      '2026-02-30',
      '2027-02-29',
      '2026-2-3',
      '2026-13-01',
      '2026-00-10',
      '2026-12-17T00:00:00Z',
      '',
    ])
      expect(isValidIsoDate(bad)).toBe(false);
  });
});

describe('day arithmetic', () => {
  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('finds month bounds', () => {
    expect(startOfMonth('2026-12-17')).toBe('2026-12-01');
    expect(endOfMonth('2026-02-10')).toBe('2026-02-28');
    expect(endOfMonth('2028-02-10')).toBe('2028-02-29');
    expect(startOfPreviousMonth('2027-01-15')).toBe('2026-12-01');
    expect(endOfPreviousMonth('2027-01-15')).toBe('2026-12-31');
    expect(endOfPreviousMonth('2026-03-31')).toBe('2026-02-28');
  });
});

describe('isValidTimeZone', () => {
  it('accepts IANA names', () => {
    for (const tz of [
      'Asia/Ho_Chi_Minh',
      'Europe/London',
      'America/New_York',
      'UTC',
      'Etc/GMT-7',
    ])
      expect(isValidTimeZone(tz)).toBe(true);
  });

  it('rejects unknown names', () => {
    expect(isValidTimeZone('Mars/Base')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('rejects raw offsets, which Postgres reads with the opposite sign', () => {
    for (const tz of ['+07:00', '-05:00', '+0700'])
      expect(isValidTimeZone(tz)).toBe(false);
  });
});

describe('localDate', () => {
  it('gives the day an instant falls on in a timezone', () => {
    expect(
      localDate(new Date('2026-11-30T18:00:00Z'), 'Asia/Ho_Chi_Minh'),
    ).toBe('2026-12-01');
    expect(localDate(new Date('2026-11-30T18:00:00Z'), 'Europe/London')).toBe(
      '2026-11-30',
    );
  });

  it('follows daylight saving time', () => {
    // 2026-07-01T03:30Z is 23:30 the previous day in New York (UTC-4 in summer).
    expect(
      localDate(new Date('2026-07-01T03:30:00Z'), 'America/New_York'),
    ).toBe('2026-06-30');
    // 2026-01-01T04:30Z is 23:30 the previous day in New York (UTC-5 in winter).
    expect(
      localDate(new Date('2026-01-01T04:30:00Z'), 'America/New_York'),
    ).toBe('2025-12-31');
  });
});

describe('parseUtcInstant', () => {
  it('parses strict UTC timestamps', () => {
    expect(parseUtcInstant('2026-12-16T23:00:00Z')?.toISOString()).toBe(
      '2026-12-16T23:00:00.000Z',
    );
    expect(parseUtcInstant('2026-12-16T23:00:00.123Z')?.toISOString()).toBe(
      '2026-12-16T23:00:00.123Z',
    );
  });

  it('rejects offsets, missing zones, impossible days and day-only values', () => {
    for (const bad of [
      '2026-12-17T06:00:00+07:00',
      '2026-12-16 23:00:00Z',
      '2026-12-16T23:00:00',
      '2026-02-30T10:00:00Z',
      '2026-12-16',
      '2026-12-16T24:00:00Z',
      '2026-12-16T23:60:00Z',
    ])
      expect(parseUtcInstant(bad)).toBeNull();
  });
});
