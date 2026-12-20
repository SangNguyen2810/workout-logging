import {
  endOfPreviousMonth,
  startOfMonth,
  startOfPreviousMonth,
  type IsoDate,
} from '../common/dates.js';

export type DateRange = { from: IsoDate; to: IsoDate };

export type PeriodQuery = {
  from?: IsoDate;
  to?: IsoDate;
  compareFrom?: IsoDate;
  compareTo?: IsoDate;
};

/**
 * The periods a PR request compares. With no dates: this month to date against all of last month.
 * With from/to only: that range, no comparison. With all four: both as given. Which combinations are
 * allowed, and range order, are checked by the request schema.
 */
export function resolvePeriods(
  q: PeriodQuery,
  today: IsoDate,
): { current: DateRange; previous: DateRange | null } {
  if (q.from && q.to) {
    const previous =
      q.compareFrom && q.compareTo
        ? { from: q.compareFrom, to: q.compareTo }
        : null;
    return { current: { from: q.from, to: q.to }, previous };
  }
  return {
    current: { from: startOfMonth(today), to: today },
    previous: {
      from: startOfPreviousMonth(today),
      to: endOfPreviousMonth(today),
    },
  };
}
