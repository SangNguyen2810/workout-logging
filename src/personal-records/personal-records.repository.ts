import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';
import { DRIZZLE, type Db } from '../database/database.module.js';
import {
  onOrAfterLocalDay,
  onOrBeforeLocalDay,
} from '../database/local-days.js';
import { workoutSets } from '../database/schema.js';
import type { Unit } from '../units/units.registry.js';
import type { DateRange } from './periods.js';

export type Metric = 'maxWeight' | 'maxVolume' | 'bestEstimated1RM';

export const METRICS: readonly Metric[] = [
  'maxWeight',
  'maxVolume',
  'bestEstimated1RM',
];

const METRIC_COLUMNS = {
  maxWeight: workoutSets.weightKg,
  maxVolume: workoutSets.volumeKg,
  bestEstimated1RM: workoutSets.e1rmKg,
} as const;

export type BestSetRow = {
  weight: number;
  unit: Unit;
  weightKg: number;
  reps: number;
  performedAt: Date;
  valueKg: number;
};

@Injectable()
export class PersonalRecordsRepository {
  constructor(@Inject(DRIZZLE) private readonly db: Db) {}

  /**
   * The best set for one metric, over all time or a range of local days. Ties go to the earliest set:
   * when the record was first reached. Every column read is in the covering PR index, so this is an
   * index-only scan over one user's sets for one exercise.
   */
  async best(
    userId: string,
    exerciseId: number,
    metric: Metric,
    range: DateRange | null,
    timeZone: string,
  ): Promise<BestSetRow | null> {
    const s = workoutSets;
    const column = METRIC_COLUMNS[metric];
    const [row] = await this.db
      .select({
        weight: s.weight,
        unit: s.unit,
        weightKg: s.weightKg,
        reps: s.reps,
        performedAt: s.performedAt,
        valueKg: column,
      })
      .from(s)
      .where(
        and(
          eq(s.userId, userId),
          eq(s.exerciseId, exerciseId),
          range
            ? onOrAfterLocalDay(s.performedAt, range.from, timeZone)
            : undefined,
          range
            ? onOrBeforeLocalDay(s.performedAt, range.to, timeZone)
            : undefined,
        ),
      )
      .orderBy(desc(column), asc(s.performedAt), asc(s.id))
      .limit(1);
    if (!row) return null;
    // Stored units were validated against the registry when logged; generated columns are never null.
    return { ...row, unit: row.unit as Unit, valueKg: row.valueKg! };
  }
}
