import { localDate, type IsoDate } from '../common/dates.js';
import type { ExerciseRow } from '../exercises/exercises.repository.js';
import type { UnitConverter } from '../units/unit-converter.js';
import type { Unit } from '../units/units.registry.js';

export type WorkoutEntryView = {
  id: string;
  performedAt: string;
  date: IsoDate;
  exercise: { id: string; name: string; muscleGroups: string[] };
  sets: Array<{ setNumber: number; reps: number; weight: number; unit: Unit }>;
};

export type StoredSet = {
  setNumber: number;
  reps: number;
  weight: number;
  unit: Unit;
  weightKg: number;
};

export type StoredEntry = {
  id: number;
  performedAt: Date;
  exercise: ExerciseRow;
  sets: StoredSet[];
};

/**
 * The response shape for logged and listed workouts. `date` is the entry's local day in the user's
 * current timezone; weights are as entered unless another unit is requested.
 */
export function toEntryView(
  entry: StoredEntry,
  timeZone: string,
  units: UnitConverter,
  targetUnit: Unit | undefined,
): WorkoutEntryView {
  return {
    id: String(entry.id),
    performedAt: entry.performedAt.toISOString(),
    date: localDate(entry.performedAt, timeZone),
    exercise: {
      id: String(entry.exercise.id),
      name: entry.exercise.name,
      muscleGroups: entry.exercise.muscleGroups,
    },
    sets: entry.sets.map((set) => ({
      setNumber: set.setNumber,
      reps: set.reps,
      ...units.present(set, targetUnit),
    })),
  };
}
