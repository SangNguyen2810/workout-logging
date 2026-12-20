// Test data for the load-test scenarios: names and filters come from the exercise catalog the
// service syncs at startup, so every filter the scenarios send is one the service accepts.

const catalog = JSON.parse(open('../../config/exercises.json'));

export const EXERCISES = catalog.exercises.map((e) => e.name);
export const MUSCLE_GROUPS = catalog.muscleGroups.map((g) => g.code);

/** Mirrors src/units/units.registry.ts. */
export const UNITS = ['kg', 'lb'];
const LB_TO_KG = 0.45359237;
const LB_SHARE = 0.2;

/** Partial names coaches type into the history search; each matches several catalog exercises. */
export const SEARCH_TERMS = ['bench', 'squat', 'deadlift', 'press', 'row', 'curl'];

/** Exercises with a starting history for every load-test client, so record queries find sets. */
export const PR_EXERCISES = ['Bench Press', 'Squat', 'Deadlift', 'Overhead Press'];

const DAY_MS = 24 * 3600 * 1000;

export function randInt(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

export function pick(items) {
  return items[Math.floor(Math.random() * items.length)];
}

/** A `YYYY-MM-DD` day `daysAgo` days before today (UTC; a day either side is fine for load). */
export function day(daysAgo) {
  return new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

/** Sets the way a client trains: plates in 2.5 steps in their unit, at most 1000 kg. */
function sets(count) {
  const unit = Math.random() < LB_SHARE ? 'lb' : 'kg';
  return Array.from({ length: count }, () => {
    const kg = 20 + Math.random() * 180;
    const inUnit = unit === 'lb' ? kg / LB_TO_KG : kg;
    return {
      reps: randInt(1, 12),
      weight: Math.round(inUnit / 2.5) * 2.5,
      unit,
    };
  });
}

function entry(exerciseName, performedAt) {
  return {
    performedAt: performedAt.toISOString(),
    exerciseName,
    sets: sets(randInt(1, 5)),
  };
}

/**
 * The body of a client logging a session just now: 1–3 exercises, performed within the last
 * minute. Kept in the past so the server's 5-minute future limit never rejects it.
 */
export function sessionBody() {
  const count = randInt(1, 3);
  return {
    entries: Array.from({ length: count }, () =>
      entry(pick(EXERCISES), new Date(Date.now() - randInt(0, 60_000))),
    ),
  };
}

/**
 * A starting history for a new load-test client: `count` entries (at most 100, the request
 * limit) spread over the last `days` days. The first entries cycle through PR_EXERCISES so every
 * client has sets for each of them.
 */
export function historyBody(count, days) {
  const now = Date.now();
  return {
    entries: Array.from({ length: count }, (_, i) =>
      entry(
        i < PR_EXERCISES.length * 4 ? PR_EXERCISES[i % PR_EXERCISES.length] : pick(EXERCISES),
        new Date(now - DAY_MS / 24 - Math.random() * days * DAY_MS),
      ),
    ),
  };
}

/** History query params: page 1 unfiltered, or filtered by name, muscle group or the last month. */
export function historyFilter() {
  switch (randInt(0, 3)) {
    case 0:
      return {};
    case 1:
      return { exercise: pick(SEARCH_TERMS) };
    case 2:
      return { muscleGroup: pick(MUSCLE_GROUPS) };
    default:
      return { from: day(30), to: day(0) };
  }
}

/** Personal-record query params: the default periods, or the last 30 days against the 30 before. */
export function prQuery() {
  const base = { exercise: pick(PR_EXERCISES), unit: pick(UNITS) };
  if (Math.random() < 0.5) return base;
  return {
    ...base,
    from: day(29),
    to: day(0),
    compareFrom: day(59),
    compareTo: day(30),
  };
}
