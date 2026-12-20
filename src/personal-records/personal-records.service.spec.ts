import { fixedClock } from '../common/clock.js';
import type { DateRange } from './periods.js';
import type { ExerciseCatalogService } from '../exercises/exercise-catalog.service.js';
import { UnitConverter } from '../units/unit-converter.js';
import type { UsersService } from '../users/users.service.js';
import type {
  BestSetRow,
  Metric,
  PersonalRecordsRepository,
} from './personal-records.repository.js';
import { PersonalRecordsService } from './personal-records.service.js';

const LB = 0.45359237;
const bench = {
  id: 4,
  name: 'Bench Press',
  normalizedName: 'bench press',
  muscleGroups: ['chest'],
};

type Best = Partial<Record<Metric, BestSetRow>>;

/** A fake repository answering per period: the key is `from..to`, or `all` for all time. */
function fakeRepository(byPeriod: Record<string, Best>) {
  return {
    best: async (
      _userId: string,
      _exerciseId: number,
      metric: Metric,
      range: DateRange | null,
    ) =>
      byPeriod[range ? `${range.from}..${range.to}` : 'all']?.[metric] ?? null,
  } as unknown as PersonalRecordsRepository;
}

function setRow(
  weight: number,
  unit: 'kg' | 'lb',
  reps: number,
  performedAt: string,
  metric: Metric,
): BestSetRow {
  const weightKg = unit === 'lb' ? weight * LB : weight;
  const valueKg =
    metric === 'maxWeight'
      ? weightKg
      : metric === 'maxVolume'
        ? weightKg * reps
        : weightKg * (1 + reps / 30);
  return {
    weight,
    unit,
    weightKg,
    reps,
    performedAt: new Date(performedAt),
    valueKg,
  };
}

function allMetrics(
  weight: number,
  unit: 'kg' | 'lb',
  reps: number,
  performedAt: string,
): Best {
  return {
    maxWeight: setRow(weight, unit, reps, performedAt, 'maxWeight'),
    maxVolume: setRow(weight, unit, reps, performedAt, 'maxVolume'),
    bestEstimated1RM: setRow(
      weight,
      unit,
      reps,
      performedAt,
      'bestEstimated1RM',
    ),
  };
}

function service(
  byPeriod: Record<string, Best>,
  exercise: typeof bench | null = bench,
) {
  const users = {
    requireUser: async () => ({ id: 'u1', timezone: 'Asia/Ho_Chi_Minh' }),
  } as unknown as UsersService;
  const catalog = {
    findByName: async () => exercise,
  } as unknown as ExerciseCatalogService;
  return new PersonalRecordsService(
    fakeRepository(byPeriod),
    users,
    catalog,
    new UnitConverter(),
    fixedClock('2026-12-17T05:00:00Z'),
  );
}

describe('PersonalRecordsService', () => {
  const nov = '2026-11-01..2026-11-30';
  const dec = '2026-12-01..2026-12-17';

  it('computes the change between this month and last month', async () => {
    const { data } = await service({
      all: allMetrics(102.5, 'kg', 3, '2026-12-05T03:00:00Z'),
      [dec]: allMetrics(102.5, 'kg', 3, '2026-12-05T03:00:00Z'),
      [nov]: allMetrics(100, 'kg', 5, '2026-11-10T03:00:00Z'),
    }).get('u1', { exercise: 'bench press', unit: 'kg' });
    expect(data.current).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-17',
    });
    expect(data.previous).toMatchObject({
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(data.change).toEqual({
      maxWeight: 2.5,
      maxVolume: -192.5,
      bestEstimated1RM: -3.92,
    });
  });

  it('reports each record with its local date', async () => {
    const { data } = await service({
      all: allMetrics(110, 'kg', 1, '2026-11-30T18:00:00Z'),
    }).get('u1', {
      exercise: 'bench press',
      unit: 'kg',
    });
    expect(data.allTime.maxWeight).toEqual({
      value: 110,
      reps: 1,
      weight: 110,
      performedAt: '2026-11-30T18:00:00.000Z',
      date: '2026-12-01',
    });
  });

  it('has null records for an empty period and a null change for it', async () => {
    const { data } = await service({
      all: allMetrics(100, 'kg', 5, '2026-11-10T03:00:00Z'),
      [nov]: allMetrics(100, 'kg', 5, '2026-11-10T03:00:00Z'),
    }).get('u1', { exercise: 'bench press', unit: 'kg' });
    expect(data.current?.records).toBeNull();
    expect(data.change).toEqual({
      maxWeight: null,
      maxVolume: null,
      bestEstimated1RM: null,
    });
  });

  it('converts volume from the stored kg metric, not from a rounded weight', async () => {
    const row = allMetrics(185, 'lb', 8, '2026-12-05T03:00:00Z');
    const inLb = await service({ all: row }).get('u1', {
      exercise: 'bench press',
      unit: 'lb',
    });
    expect(inLb.data.allTime.maxVolume).toMatchObject({
      value: 1480,
      weight: 185,
    });
    const inKg = await service({ all: row }).get('u1', {
      exercise: 'bench press',
      unit: 'kg',
    });
    expect(inKg.data.allTime.maxVolume).toMatchObject({
      value: 671.32,
      weight: 83.91,
    });
    expect(inKg.data.allTime.maxWeight).toMatchObject({
      value: 83.91,
      weight: 83.91,
    });
  });

  it('omits the comparison when only from/to are given', async () => {
    const { data } = await service({}).get('u1', {
      exercise: 'bench press',
      unit: 'kg',
      from: '2026-01-01',
      to: '2026-06-30',
    });
    expect(data.current).toEqual({
      from: '2026-01-01',
      to: '2026-06-30',
      records: null,
    });
    expect(data).not.toHaveProperty('previous');
    expect(data).not.toHaveProperty('change');
  });

  it('returns null records and a message for an exercise never logged', async () => {
    const result = await service({}).get('u1', {
      exercise: 'bench press',
      unit: 'kg',
    });
    expect(result.data.allTime).toEqual({
      maxWeight: null,
      maxVolume: null,
      bestEstimated1RM: null,
    });
    expect(result.message).toBe('No sets logged for this exercise');
  });

  it('returns null records and a message for an exercise that does not exist', async () => {
    const result = await service({}, null).get('u1', {
      exercise: 'Zercher Squat',
      unit: 'kg',
    });
    expect(result.data.exercise).toBeNull();
    expect(result.data.allTime).toEqual({
      maxWeight: null,
      maxVolume: null,
      bestEstimated1RM: null,
    });
    expect(result.data.current?.records).toBeNull();
    expect(result.message).toBe('No sets logged for this exercise');
  });
});
