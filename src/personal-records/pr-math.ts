// Reference formulas for personal records. The database computes the same values as generated
// columns on workout_sets (volume_kg, e1rm_kg); these mirror them for tests and documentation.

export function volume(reps: number, weightKg: number): number {
  return weightKg * reps;
}

/** Epley estimated one-rep max, applied to every rep count including 1-rep sets. */
export function estimated1RM(reps: number, weightKg: number): number {
  return weightKg * (1 + reps / 30);
}
