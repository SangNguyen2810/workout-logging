import { Inject, Injectable } from '@nestjs/common';
import { MESSAGES } from '../common/api-messages.js';
import { CLOCK, type Clock } from '../common/clock.js';
import { localDate, type IsoDate } from '../common/dates.js';
import { ExerciseCatalogService } from '../exercises/exercise-catalog.service.js';
import { round2, UnitConverter } from '../units/unit-converter.js';
import type { Unit } from '../units/units.registry.js';
import { UsersService } from '../users/users.service.js';
import { resolvePeriods, type DateRange } from './periods.js';
import {
  METRICS,
  PersonalRecordsRepository,
  type BestSetRow,
  type Metric,
} from './personal-records.repository.js';
import type { PrQuery } from './personal-records.schemas.js';

export type RecordView = {
  value: number;
  reps: number;
  weight: number;
  performedAt: string;
  date: IsoDate;
};
export type Records = Record<Metric, RecordView | null>;
export type PeriodView = {
  from: IsoDate;
  to: IsoDate;
  records: Records | null;
};

export type PersonalRecordsView = {
  exercise: { id: string; name: string } | null;
  unit: Unit;
  allTime: Records;
  current: PeriodView;
  previous?: PeriodView;
  change?: Record<Metric, number | null>;
};

const EMPTY_RECORDS: Records = {
  maxWeight: null,
  maxVolume: null,
  bestEstimated1RM: null,
};

@Injectable()
export class PersonalRecordsService {
  constructor(
    private readonly repository: PersonalRecordsRepository,
    private readonly users: UsersService,
    private readonly catalog: ExerciseCatalogService,
    private readonly units: UnitConverter,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * All-time PRs plus a period and, unless only from/to were given, a comparison period with the change
   * per metric. Periods are local days in the user's timezone; by default this month to date against all
   * of last month. An exercise that was never logged, or doesn't exist, is not an error.
   */
  async get(
    userId: string,
    q: PrQuery,
  ): Promise<{ data: PersonalRecordsView; message: string | null }> {
    const user = await this.users.requireUser(userId);
    const periods = resolvePeriods(q, this.clock.today(user.timezone));
    const exercise = await this.catalog.findByName(q.exercise);

    const recordsFor = async (
      range: DateRange | null,
    ): Promise<Records | null> => {
      if (!exercise) return null;
      const rows = await Promise.all(
        METRICS.map((metric) =>
          this.repository.best(
            userId,
            exercise.id,
            metric,
            range,
            user.timezone,
          ),
        ),
      );
      if (rows.every((row) => row === null)) return null;
      return Object.fromEntries(
        METRICS.map((metric, i) => [
          metric,
          rows[i] && this.toRecord(metric, rows[i], q.unit, user.timezone),
        ]),
      ) as Records;
    };

    const [allTime, current, previous] = await Promise.all([
      recordsFor(null),
      recordsFor(periods.current),
      periods.previous ? recordsFor(periods.previous) : Promise.resolve(null),
    ]);

    const data: PersonalRecordsView = {
      exercise: exercise
        ? { id: String(exercise.id), name: exercise.name }
        : null,
      unit: q.unit,
      allTime: allTime ?? EMPTY_RECORDS,
      current: { ...periods.current, records: current },
    };
    if (periods.previous) {
      data.previous = { ...periods.previous, records: previous };
      data.change = Object.fromEntries(
        METRICS.map((metric) => {
          const [now, before] = [current?.[metric], previous?.[metric]];
          return [
            metric,
            now && before ? round2(now.value - before.value) : null,
          ];
        }),
      ) as Record<Metric, number | null>;
    }
    return { data, message: allTime ? null : MESSAGES.personalRecords.NO_SETS };
  }

  /**
   * `weight` is shown like history (unchanged when the unit matches the one entered); volume and
   * estimated 1RM are converted from the stored kg metric, never multiplied from a rounded weight.
   */
  private toRecord(
    metric: Metric,
    row: BestSetRow,
    unit: Unit,
    timeZone: string,
  ): RecordView {
    const { weight } = this.units.present(row, unit);
    return {
      value:
        metric === 'maxWeight'
          ? weight
          : round2(this.units.fromKg(row.valueKg, unit)),
      reps: row.reps,
      weight,
      performedAt: row.performedAt.toISOString(),
      date: localDate(row.performedAt, timeZone),
    };
  }
}
