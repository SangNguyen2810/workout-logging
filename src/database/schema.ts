import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';

// Every stored time is an instant (timestamptz). Local days are computed on read from the user's timezone.
const instant = (name: string) =>
  timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => instant('created_at').notNull().defaultNow();

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  name: text('name'),
  timezone: text('timezone').notNull().default('Asia/Ho_Chi_Minh'),
  createdAt: createdAt(),
  updatedAt: instant('updated_at').notNull().defaultNow(),
});

// Also indexed by a pg_trgm GIN index on normalized_name, created in a hand-written migration
// (drizzle/0001_*) because it needs the pg_trgm extension first.
export const exercises = pgTable('exercises', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  name: text('name').notNull(),
  normalizedName: text('normalized_name').notNull().unique(),
  inCatalog: boolean('in_catalog').notNull().default(false),
  createdAt: createdAt(),
});

export const muscleGroups = pgTable('muscle_groups', {
  id: smallint('id').primaryKey().generatedAlwaysAsIdentity(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
});

export const exerciseMuscleGroups = pgTable(
  'exercise_muscle_groups',
  {
    exerciseId: bigint('exercise_id', { mode: 'number' })
      .notNull()
      .references(() => exercises.id, { onDelete: 'cascade' }),
    muscleGroupId: smallint('muscle_group_id')
      .notNull()
      .references(() => muscleGroups.id),
  },
  (t) => [
    primaryKey({ columns: [t.exerciseId, t.muscleGroupId] }),
    index('exercise_muscle_groups_group_idx').on(t.muscleGroupId, t.exerciseId),
  ],
);

export const workoutEntries = pgTable(
  'workout_entries',
  {
    id: bigint('id', { mode: 'number' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    exerciseId: bigint('exercise_id', { mode: 'number' })
      .notNull()
      .references(() => exercises.id),
    performedAt: instant('performed_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    // History with no exercise filter.
    index('workout_entries_user_history_idx').on(
      t.userId,
      t.performedAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    // History filtered by exercise.
    index('workout_entries_user_exercise_history_idx').on(
      t.userId,
      t.exerciseId,
      t.performedAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
  ],
);

// user_id, exercise_id and performed_at are copied from the entry so PR queries never join.
// The covering PR index (user_id, exercise_id, performed_at) INCLUDE (...) is created in a
// hand-written migration (drizzle/0001_*) because Drizzle can't express INCLUDE.
export const workoutSets = pgTable(
  'workout_sets',
  {
    id: bigint('id', { mode: 'number' })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    entryId: bigint('entry_id', { mode: 'number' })
      .notNull()
      .references(() => workoutEntries.id, { onDelete: 'cascade' }),
    setNumber: smallint('set_number').notNull(),
    reps: integer('reps').notNull(),
    weight: numeric('weight', { mode: 'number' }).notNull(),
    unit: text('unit').notNull(),
    weightKg: numeric('weight_kg', { mode: 'number' }).notNull(),
    volumeKg: numeric('volume_kg', { mode: 'number' }).generatedAlwaysAs(
      sql`weight_kg * reps`,
    ),
    e1rmKg: numeric('e1rm_kg', { mode: 'number' }).generatedAlwaysAs(
      sql`weight_kg * (1 + reps / 30.0)`,
    ),
    userId: text('user_id').notNull(),
    exerciseId: bigint('exercise_id', { mode: 'number' }).notNull(),
    performedAt: instant('performed_at').notNull(),
  },
  (t) => [
    // Also serves loading the sets of a history page (entry_id = ANY(...) ORDER BY entry_id, set_number).
    unique('workout_sets_entry_set_number_key').on(t.entryId, t.setNumber),
    check('workout_sets_reps_positive', sql`${t.reps} > 0`),
    check('workout_sets_weight_non_negative', sql`${t.weight} >= 0`),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    response: jsonb('response'),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.key] })],
);
