# 0003: How we store muscle groups

- **Status:** Accepted
- **Date:** 2026-12-20
- **Related:** [API design spec](../superpowers/specs/2026-12-17-workout-logging-api-design.md) §6.2, §6.4 and §6.5

## Context

Each exercise targets one or more muscle groups (bench press: chest, triceps). Muscle groups are used to:

- Filter workout history (`GET /users/:userId/workouts?muscleGroup=chest`).
- Filter the exercise list (`GET /exercises?muscleGroup=chest`).
- Show which muscles an exercise works, in history responses.

The product team must be able to change muscle groups, including adding a new group, by editing `config/exercises.json` and restarting, with no code change or migration. The catalog has about 30 exercises and roughly 12 groups. Users can also log exercises that aren't in the catalog. Those have no muscle groups.

## Problems

1. **Integrity.** A typo in the config (`quad` instead of `quads`) must not be stored as a new, silently different muscle group.
2. **Changing without a release.** Adding, renaming or removing a group must only need a config edit and a restart.
3. **Muscle groups as things the API can expose.** Clients need the list of valid groups (for a picker) and a display name for each, and a filter value that doesn't exist should give a clear error instead of an empty result.
4. **Filtering.** History and the exercise list must filter by muscle group without slowing down as history grows.

## Options

### O1. Text array on `exercises`

`exercises.muscle_groups text[]` with a GIN index. The list of valid groups exists only as validation of the config file.

#### O1 pros

- The simplest schema: one column and no joins.
- Startup sync is one upsert per exercise.
- Array containment (`muscle_groups @> ARRAY['chest']`) is fast with the GIN index.

#### O1 cons

- The database doesn't know which groups exist. Any string can be stored if the config validation has a bug or someone writes to the table directly.
- No display names or other fields per group without a second structure somewhere else.
- Renaming a group's code means rewriting every exercise's array.
- The list of valid groups can only come from the config file, not from the database.

### O2. Lookup table plus join table

```sql
muscle_groups (
  id    smallint identity PK,
  code  text NOT NULL UNIQUE,     -- 'chest', 'quads'
  name  text NOT NULL             -- 'Chest', 'Quadriceps'
)

exercise_muscle_groups (
  exercise_id      bigint   NOT NULL REFERENCES exercises ON DELETE CASCADE,
  muscle_group_id  smallint NOT NULL REFERENCES muscle_groups,
  PRIMARY KEY (exercise_id, muscle_group_id)
)
-- (muscle_group_id, exercise_id)   exercises for a muscle group
```

The config file defines the groups and links exercises to them. Startup sync writes both tables.

#### O2 pros

- The database enforces integrity: a link to a group that doesn't exist fails on the foreign key.
- Each group has a display name, and can gain more fields (body region, a primary or secondary role per exercise) with an additive migration.
- Renaming a display name changes one row.
- `GET /muscle-groups` reads straight from the table.
- Adding a group is still a config edit: sync inserts the new row.

#### O2 cons

- Two more tables and a more involved startup sync (upsert groups, upsert exercises, replace links, remove groups no longer in the config), which must run in one transaction.
- Reading an exercise with its groups needs a join or an aggregate (`array_agg`).
- No speed gain at our size. The catalog is small, and history turns `muscleGroup` into a list of exercise ids before it touches workout rows either way.

### O3. Array of a Postgres enum type

`CREATE TYPE muscle_group AS ENUM ('chest', 'back', ...)` and `exercises.muscle_groups muscle_group[]`.

#### O3 pros

- The database enforces integrity while keeping O1's single column and simple sync.
- Enum values are compact and sorted in declaration order.

#### O3 cons

- **Adding a group needs a migration** (`ALTER TYPE ... ADD VALUE`), which breaks the requirement that groups change by config alone. Removing or renaming a value is harder still.
- Still no display names or other fields per group.
- The list of groups is duplicated in the migration and in the config file, and the two can drift apart.

## Comparison

| Problem | O1: text array | O2: lookup + join table | O3: enum array |
| --- | --- | --- | --- |
| 1. Integrity in the database | No | Yes (foreign keys) | Yes |
| 2. Change by config only | Yes | Yes | No (migration per new group) |
| 3. Names and a list of valid groups | Config only | Yes, from the table | No names |
| 4. Filtering speed | Fast (GIN) | Fast (join index, small catalog) | Fast (GIN) |
| Moving parts | Fewest | Most | Few |

## Decision

**O2: a `muscle_groups` lookup table and an `exercise_muscle_groups` join table.**

It's the only option that enforces integrity in the database and still lets groups change through config alone. The extra sync logic is a one-time cost in one place.

Details:

- **Config file shape.** `config/exercises.json` gets two sections, `muscleGroups: [{ code, name }]` and `exercises: [{ name, aliases, muscleGroups: [code] }]`. Load-time validation rejects duplicate codes, codes not matching `^[a-z][a-z_]{0,39}$`, and exercises that name a code not in `muscleGroups`. The app refuses to start on any of these.
- **Startup sync**, in one transaction under a Postgres advisory lock so several instances starting together don't conflict:
  1. Upsert every group by `code` (updating `name`).
  2. Mark every exercise `in_catalog = false`, then upsert every catalog exercise by `normalized_name` with `in_catalog = true`. `GET /exercises` lists only catalog exercises, so exercises clients typed themselves stay out of the shared list.
  3. Delete all rows in `exercise_muscle_groups`, then insert the links from the config. The config is the only source of links, and exercises not in the catalog have none.
  4. Delete groups that are no longer in the config. No links point to them after step 3.
- **No primary or secondary role** for now. It can be added later as a column on `exercise_muscle_groups`.
- **Responses** carry group codes (`"muscleGroups": ["chest", "triceps"]`). `GET /muscle-groups` returns `{ code, name }` for clients that need display names.
- **Unknown filter value.** `muscleGroup` on history and `/exercises` must be a known code, otherwise `400 VALIDATION_ERROR` with the message `muscleGroup must be one of: <codes>`. The valid codes come from the catalog's in-memory list, read each time a request is validated.

## Consequences

- `exercises.muscle_groups` and its GIN index are removed.
- The catalog service keeps the group list in memory after sync, for validation and `GET /muscle-groups`.
- Removing a group from the config removes it from every exercise at the next restart.
- Filters like `muscleGroup=chst` now fail loudly instead of returning an empty list.

## Revisit when

- Coaches need to know which muscles an exercise mainly works. Then add `role` (`primary` | `secondary`) to `exercise_muscle_groups`.
- The catalog grows into thousands of exercises edited through an admin API instead of a file. Then replace the delete-and-reinsert link sync with per-exercise diffs.
