import { resolvePeriods } from './periods.js';

describe('resolvePeriods', () => {
  it('compares this month to date with all of last month by default', () => {
    expect(resolvePeriods({}, '2026-12-17')).toEqual({
      current: { from: '2026-12-01', to: '2026-12-17' },
      previous: { from: '2026-11-01', to: '2026-11-30' },
    });
  });

  it('crosses the year boundary in January', () => {
    expect(resolvePeriods({}, '2027-01-15').previous).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
  });

  it('uses the real length of last month', () => {
    expect(resolvePeriods({}, '2026-03-31').previous).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(resolvePeriods({}, '2028-03-01').previous).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
  });

  it('covers only the first day on the 1st of a month', () => {
    expect(resolvePeriods({}, '2026-12-01').current).toEqual({
      from: '2026-12-01',
      to: '2026-12-01',
    });
  });

  it('has no comparison when only from/to are given', () => {
    expect(
      resolvePeriods({ from: '2026-01-01', to: '2026-06-30' }, '2026-12-17'),
    ).toEqual({
      current: { from: '2026-01-01', to: '2026-06-30' },
      previous: null,
    });
  });

  it('uses both ranges when all four dates are given', () => {
    expect(
      resolvePeriods(
        {
          from: '2026-07-01',
          to: '2026-12-31',
          compareFrom: '2026-01-01',
          compareTo: '2026-06-30',
        },
        '2026-12-17',
      ),
    ).toEqual({
      current: { from: '2026-07-01', to: '2026-12-31' },
      previous: { from: '2026-01-01', to: '2026-06-30' },
    });
  });
});
