# Workout Logging API — Design

Status: approved · 2026-12-17 · revised 2026-12-20 (users and timezone-aware times, see docs/engineering/0001 and 0002; muscle group tables, see 0003; idempotent logging, see 0004; review fixes: response envelope, covering PR index, cursors bound to filters, curated exercise list; Vitest and oxlint, the NestJS 12 defaults) · revised 2026-12-22 (error boundaries: a message per validation rule, shared text-field rule, `415`, `/health` `503`, weight decimals; database timeouts and `503` when the database is unavailable, see 0006)

## 1. Intent

Coaches on a fitness coaching platform build workout programs for their clients and need to see how each client is progressing. This service is the backend for that: client apps log the exercises and sets a client performed, coaches browse a client's training history, and both see personal records (PRs) and how they moved from one period to the next.

The service has to stay fast for clients with years of history, accept weights in whichever unit the client trains in, and let the product team change exercise metadata (such as muscle groups) without a code release.

## 2. Goals, non-goals, anti-goals

**Goals**
- Manage users and their timezone, so every client's days and months follow their own local time.
- Log workouts in bulk (several exercises per request), each with the UTC moment it happened; kg and lb, normalized to kg and stored alongside the original.
- Safe retries: a logging request repeated with the same `Idempotency-Key` is saved once.
- History filtered by partial exercise name, date range and muscle group; returned in a requested unit; cursor-paginated.
- PRs per user and exercise: heaviest set, highest-volume set, best Epley 1RM, each with its date; this period vs a previous one.
- Bad input is rejected with clear, field-level errors in one consistent shape; empty results are not errors.
- Fast with 50,000+ entries per user, verified with a seed script and measured timings.
- `docker compose up` runs the service and its database locally.

**Non-goals**: authentication (handled upstream; userId is a path parameter), user profiles beyond a name and timezone, deleting users, editing or deleting entries, a UI.

**Anti-goals** (failures even if the endpoints work)
- Clever code a new team member can't follow or safely extend.
- Unit or muscle group knowledge scattered through business logic.
- Validation errors that are vague or come in different shapes.
- Offset pagination or full scans that slow down as history grows.

## 3. Constraints

- Node 22, **NestJS 12**, TypeScript strict.
- **PostgreSQL 17** (chosen; see §4).
- **Zod 4** for validation, through our own NestJS pipe: `nestjs-zod` supports only NestJS 10–11.
- Docker Compose for the app and the database.

## 4. Approaches considered

| | Approach | Verdict |
|---|---|---|
| **A** | PostgreSQL; exercises/entries/sets tables; PRs computed on read | **Picked** |
| B | PostgreSQL; PRs pre-computed on every write | Rejected: concurrent writes race on the PR row, and arbitrary date ranges still need the raw sets. Kept as an "at scale" option for all-time PRs. |
| C | MongoDB; sets embedded in each entry document | Rejected: PRs need `$unwind` over arrays, and exercise and muscle group data must be duplicated or looked up. |

Why A: PRs are filtering plus "top 1 by X" over one user's sets for one exercise, which fits SQL with a composite index. Writes are plain inserts, so concurrent logs never conflict.

## 5. Key decisions

1. **Database:** PostgreSQL, PRs computed on read (approach A).
2. **Every stored time is a `timestamptz`; days are computed on read.** Clients send the moment a workout happened as a strict UTC timestamp (`performedAt`, ending in `Z`). Only `performed_at timestamptz` is stored. The local day is computed from it with the user's timezone whenever a query or response needs it. See [engineering doc 0001](../../engineering/0001-date-time-storage.md) and [0002](../../engineering/0002-performed-at.md).
3. **Each user has a timezone.** `users.timezone` is an IANA name, `NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'`. Day filters, "today" and "this month vs last month" all use the user's timezone. Users are created explicitly; requests for an unknown user return `404`.
4. **Bulk logging is all-or-nothing:** one transaction; any invalid entry rejects the whole request with field-level errors.
5. **Validation uses Zod** in our own `ZodValidationPipe` on NestJS 12.
6. **Requests rejected by validation (`400 VALIDATION_ERROR`) are logged** as one structured `warn` line per request: event `validation_failed`, `userId`, method and route, and each issue's path and code. The raw body is not logged. Other client errors (`404`, `409`, `413`, `415`) get only the access log line every request gets; unexpected failures (`500`) are also logged at `error` with the full error.
7. **Muscle groups are a lookup table plus a join table**, both synced from `config/exercises.json`, so the database enforces which groups exist and groups still change by config alone. See [engineering doc 0003](../../engineering/0003-muscle-groups.md).
8. **Workout logging is idempotent per request** through an optional `Idempotency-Key` header, stored per user with a hash of the body. See [engineering doc 0004](../../engineering/0004-idempotent-logging.md).
9. **Every success response has one envelope:** the payload under `data`, with `message` beside it where the endpoint has one.

## 6. Design

### 6.1 Architecture

```
HTTP ─▶ Controller ─▶ ZodValidationPipe ─▶ Service ─▶ Repository (Drizzle) ─▶ PostgreSQL
                                             │
                                  UnitConverter · ExerciseCatalog · Clock
```

NestJS modules:
- `users`: create, read and update users (name, timezone).
- `workouts`: logging and history.
- `personal-records`: PR queries and comparison.
- `exercises`: the catalog, synced from a config file at startup.
- `units`: the unit registry and conversion.
- `common`: Zod pipe, shared field schemas (`fields.ts`), every error code and message (`api-messages.ts`), global exception filter, logging, `Clock`.
- `database`: Drizzle client and migrations.
- `health`: `/health`, with a database check.

Services depend on injected interfaces (`UnitConverter`, `ExerciseCatalog`, `Clock`, repositories), so unit tests use fakes and need no database.

### 6.2 Data model

```sql
users (
  id          text PRIMARY KEY,                           -- 1–64 chars of [A-Za-z0-9_-]
  name        text,                                       -- optional display name, ≤ 100 chars
  timezone    text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',   -- IANA name, validated in app
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
)

exercises (
  id              bigint identity PK,
  name            text NOT NULL,             -- display name, first spelling seen
  normalized_name text NOT NULL UNIQUE,      -- lower(trim(collapse spaces))
  in_catalog      boolean NOT NULL DEFAULT false,  -- true while listed in config/exercises.json
  created_at      timestamptz NOT NULL DEFAULT now()
)
-- pg_trgm GIN index on normalized_name

muscle_groups (
  id    smallint identity PK,
  code  text NOT NULL UNIQUE,     -- 'chest', 'quads'; ^[a-z][a-z_]{0,39}$
  name  text NOT NULL             -- display name, e.g. 'Quadriceps'
)

exercise_muscle_groups (
  exercise_id      bigint   NOT NULL REFERENCES exercises ON DELETE CASCADE,
  muscle_group_id  smallint NOT NULL REFERENCES muscle_groups,
  PRIMARY KEY (exercise_id, muscle_group_id)
)
-- (muscle_group_id, exercise_id)                 exercises for a muscle group

workout_entries (
  id           bigint identity PK,
  user_id      text NOT NULL REFERENCES users,
  exercise_id  bigint NOT NULL REFERENCES exercises,
  performed_at timestamptz NOT NULL,             -- the UTC moment the workout happened
  created_at   timestamptz NOT NULL DEFAULT now()
)
-- (user_id, performed_at DESC, id DESC)                  history, no exercise filter
-- (user_id, exercise_id, performed_at DESC, id DESC)     history filtered by exercise

workout_sets (
  id           bigint identity PK,
  entry_id     bigint NOT NULL REFERENCES workout_entries ON DELETE CASCADE,
  set_number   smallint NOT NULL,             -- 1-based order within the entry
  reps         integer NOT NULL CHECK (reps > 0),
  weight       numeric NOT NULL CHECK (weight >= 0),  -- as entered
  unit         text NOT NULL,                 -- as entered; validated in app, no enum
  weight_kg    numeric NOT NULL,              -- normalized
  volume_kg    numeric GENERATED ALWAYS AS (weight_kg * reps) STORED,
  e1rm_kg      numeric GENERATED ALWAYS AS (weight_kg * (1 + reps / 30.0)) STORED,
  -- denormalized from the entry so PR queries never join:
  user_id      text NOT NULL,
  exercise_id  bigint NOT NULL,
  performed_at timestamptz NOT NULL,
  UNIQUE (entry_id, set_number)                -- also serves loading the sets of a history page
)
-- (user_id, exercise_id, performed_at) INCLUDE (weight_kg, volume_kg, e1rm_kg, reps, weight, unit, id)
--                                               PR queries over a time range, index-only

idempotency_keys (
  user_id      text NOT NULL REFERENCES users,
  key          text NOT NULL,                -- Idempotency-Key header, 1–255 visible ASCII characters
  request_hash text NOT NULL,                -- SHA-256 of the validated body, keys sorted
  response     json,                         -- the 201 body, stored before commit
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
)
```

Entity relationships. `workout_sets` also keeps its own copy of `user_id`, `exercise_id` and `performed_at`, with no foreign keys, so it is not linked to `users` or `exercises` here.

```mermaid
erDiagram
    users ||--o{ workout_entries : "logs"
    users ||--o{ idempotency_keys : "sends"
    exercises ||--o{ workout_entries : "is performed in"
    workout_entries ||--|{ workout_sets : "has"
    exercises ||--o{ exercise_muscle_groups : "targets"
    muscle_groups ||--o{ exercise_muscle_groups : "is targeted by"

    users {
        text id PK
        text name
        text timezone
        timestamptz created_at
        timestamptz updated_at
    }
    exercises {
        bigint id PK
        text name
        text normalized_name UK
        boolean in_catalog
        timestamptz created_at
    }
    muscle_groups {
        smallint id PK
        text code UK
        text name
    }
    exercise_muscle_groups {
        bigint exercise_id PK, FK
        smallint muscle_group_id PK, FK
    }
    workout_entries {
        bigint id PK
        text user_id FK
        bigint exercise_id FK
        timestamptz performed_at
        timestamptz created_at
    }
    workout_sets {
        bigint id PK
        bigint entry_id FK
        smallint set_number
        integer reps
        numeric weight
        text unit
        numeric weight_kg
        numeric volume_kg "generated"
        numeric e1rm_kg "generated"
        text user_id "copy of entry"
        bigint exercise_id "copy of entry"
        timestamptz performed_at "copy of entry"
    }
    idempotency_keys {
        text user_id PK, FK
        text key PK
        text request_hash
        json response
        timestamptz created_at
    }
```

Notes:
- **One entry is one exercise at one moment.** Logging the same exercise twice on one day makes two entries. Both are real.
- **No day is stored.** An entry's local day is `performed_at` in the user's current timezone, computed on read. A user who changes timezone sees all history in the new timezone, with no migration.
- `exercises.in_catalog` marks exercises from the config file. `GET /exercises` lists only those; exercises a client typed themselves still work in their own history but stay out of the shared list.
- `unit` is plain text, not a DB enum or CHECK, so adding `stone` needs no migration.
- `numeric` keeps the original weight exact. If the requested unit equals the stored unit, the original value is returned unchanged, with no conversion drift.
- `user_id` is validated as 1–64 characters of `[A-Za-z0-9_-]` and references `users`. `workout_sets.user_id` is a denormalized copy with no foreign key of its own.

### 6.3 Units

A single registry is the only place units are defined:

```ts
export const UNITS = { kg: { toKg: 1 }, lb: { toKg: 0.45359237 } } as const;
```

The Zod unit enum, conversion (`toKg`, `fromKg`), the `unit` query parameter and the README list all derive from it. The registry also exports `BASE_UNIT` (`kg`, the unit with `toKg: 1`): the storage unit and the PR default, so no other file names a unit. **Adding stone is one line** (`stone: { toKg: 6.35029318 }`), plus a test. API output is rounded to 2 decimals; storage is not rounded.

### 6.4 Exercise catalog and muscle groups

- `config/exercises.json` has two sections: `muscleGroups`, the list of valid groups (`{ "code": "quads", "name": "Quadriceps" }`), and `exercises`, which maps exercise names (with aliases) to group codes (`{ "name": "Bench Press", "aliases": ["Barbell Bench Press"], "muscleGroups": ["chest", "triceps"] }`). Its path is configurable with `EXERCISE_CATALOG_PATH`. Duplicate codes, badly formed codes, or an exercise naming an unknown code stop the app from starting.
- At startup, in one transaction under a Postgres advisory lock (so instances starting together don't conflict): upsert groups by `code`; set `in_catalog = false` on every exercise, then upsert the file's exercises by `normalized_name` with `in_catalog = true`; delete all rows in `exercise_muscle_groups` and insert the links from the file; delete groups no longer in the file. Adding, renaming or removing a muscle group means editing the file and restarting; no code changes or migrations.
- The catalog service keeps the group list in memory after sync, to validate `muscleGroup` filters and serve `GET /muscle-groups`.
- Names are matched after normalizing (lowercase, trimmed, internal spaces collapsed), so "Bench Press" and " bench  press" are the same exercise. Aliases resolve to their canonical exercise.
- **An exercise not in the catalog is still accepted**: it is created with no muscle groups (no rows in `exercise_muscle_groups`). It then appears in history name searches, but not in muscle group filters or in `GET /exercises`.
- **Concurrent creation** of the same new exercise: `INSERT … ON CONFLICT (normalized_name) DO NOTHING`, then select. The unique constraint guarantees one row.

### 6.5 Endpoints

All responses are JSON. Weights in responses carry their unit. Every instant in a request or response is a UTC ISO 8601 string ending in `Z`; every `date` is a local `YYYY-MM-DD` day in the user's timezone.

**Day ranges to instants.** A filter `from`/`to` (inclusive local days) becomes the half-open UTC range from local midnight of `from` to local midnight after `to`, computed in SQL with the user's timezone. The bounds are constants, so the `performed_at` indexes are used:
```sql
performed_at >= ($from::timestamp AT TIME ZONE $tz) AND performed_at < (($to::date + 1)::timestamp AT TIME ZONE $tz)
```

**`POST /users`**: create a user
```json
{ "id": "client-42", "name": "Lan Nguyen", "timezone": "Asia/Ho_Chi_Minh" }
```
- Rules: `id` required, 1–64 characters of `[A-Za-z0-9_-]`; `name` optional, a text field (§6.6) of 1–100 characters; `timezone` optional, a valid IANA name (default `Asia/Ho_Chi_Minh`). Clients should send the device timezone.
- `201` returns `{ "data": { "id", "name", "timezone", "createdAt", "updatedAt" } }`. An existing id returns `409 CONFLICT`. Two concurrent creates of the same id: the primary key lets one succeed and the other gets `409`.

**`GET /users/:userId`**: `200` with the same shape, or `404 NOT_FOUND`.

**`PATCH /users/:userId`**: update `name` and/or `timezone` (at least one; same rules as create). `200` with the updated user, or `404`. Changing the timezone changes how all past and future workouts map to days.

**`POST /users/:userId/workouts`**: bulk log
```json
{ "entries": [
  { "performedAt": "2026-12-16T23:00:00Z", "exerciseName": "Bench Press",
    "sets": [ { "reps": 5, "weight": 100, "unit": "kg" }, { "reps": 8, "weight": 185, "unit": "lb" } ] }
] }
```
- The user must exist (`404` otherwise).
- Rules: 1–100 entries; each needs a `performedAt` that is a strict UTC timestamp (`YYYY-MM-DDTHH:mm:ss[.SSS]Z`, a real calendar date, no offsets) no earlier than `2000-01-01T00:00:00Z` and no more than 5 minutes after the server's current time; an `exerciseName` that is a text field (§6.6) of 1–100 characters; 1–50 sets. Each set needs integer `reps` from 1 to 1000; `weight` ≥ 0 and ≤ 1000 kg-equivalent (0 allows bodyweight) with at most 1 decimal place (plates and dumbbells come in steps of 0.5 or more, so 102.5 is valid and 102.25 is not); and a `unit` from the registry. Sets in one entry may mix units.
- `201` returns the created entries in the history shape (below), with ids.
- All entries are written in one transaction, using multi-row inserts (one for entries, one for sets).
- Optional header `Idempotency-Key` (1–255 visible ASCII characters). The first request with a key saves the entries and stores its `201` body. A repeat with the same key and body returns that stored body with `201` and the header `Idempotent-Replayed: true`, and saves nothing. The same key with a different body returns `409 CONFLICT`. Of two concurrent requests with one key, the second waits for the first, then replays it. See [0004](../../engineering/0004-idempotent-logging.md).
- Clients with only a day (a date picker) send **local noon** of that day in UTC, so the day survives a later timezone change of up to 12 hours.

**`GET /users/:userId/workouts`**: history
- The user must exist (`404` otherwise).
- Query: `exercise` (a text field, §6.6; partial, case-insensitive, normalized like exercise names, also matching aliases; `%` and `_` escaped), `muscleGroup` (a known group code, otherwise `400` with `muscleGroup must be one of: <codes>`), `from`, `to` (inclusive local days), `unit` (default: the unit as entered), `limit` (1–100, default 20), `cursor`.
- Order: `performed_at DESC, id DESC`, so workouts on the same day appear in the order they happened. The cursor is opaque base64url of `(performed_at, id)` plus a short hash of the filters (`exercise`, `muscleGroup`, `from`, `to`); a cursor sent with different filters returns `400`. The query is a keyset query, so page depth adds no cost. With no exercise filter, or one matching exercise, it walks one index in order. When a filter matches several exercises, Postgres either filters the `(user_id, performed_at)` index or sorts the matching rows; the benchmark (§6.8) measures that case rather than assuming it.
- Exercise and muscle group filters resolve first to a set of exercise ids (the catalog is small; the muscle group filter reads `exercise_muscle_groups` joined to `muscle_groups` by `code`), then `exercise_id = ANY($ids)` on the indexed entries.
```json
{ "data": [ { "id": "123", "performedAt": "2026-12-16T23:00:00Z", "date": "2026-12-17",
    "exercise": { "id": "4", "name": "Bench Press", "muscleGroups": ["chest","triceps"] },
    "sets": [ { "setNumber": 1, "reps": 5, "weight": 100, "unit": "kg" } ] } ],
  "pagination": { "limit": 20, "nextCursor": "…", "hasMore": true },
  "message": null }
```
- With no matches: `200`, `data: []`, `message: "No workouts found for the given filters"`.

**`GET /users/:userId/personal-records`**: PRs
- The user must exist (`404` otherwise).
- Query: `exercise` (required text field, §6.6; exact match after normalizing, aliases resolved), `unit` (default `BASE_UNIT`, kg), and optionally `from`/`to` with `compareFrom`/`compareTo` (local days).
- **Default with no dates:** `current` = this calendar month (1st → today), `previous` = all of last calendar month, both in the user's timezone.
- With `from`/`to` only: `current` is that range and there is no comparison. `compareFrom`/`compareTo` must be given together, and only alongside `from`/`to`.
- `allTime` is always included.
- Each PR is computed with `ORDER BY <metric> DESC, performed_at ASC, id ASC LIMIT 1` on the denormalized sets index, which includes every column the query reads (index-only scan). **Ties go to the earliest moment**: when the record was first reached. Each record reports both `performedAt` and its local `date`.
```json
{ "data": { "exercise": { "id": "4", "name": "Bench Press" }, "unit": "kg",
  "allTime":  { "maxWeight": { "value": 120, "reps": 1, "weight": 120, "performedAt": "2026-11-02T00:30:00Z", "date": "2026-11-02" },
                "maxVolume": { "value": 1000, "reps": 10, "weight": 100, "performedAt": "2026-10-11T11:00:00Z", "date": "2026-10-11" },
                "bestEstimated1RM": { "value": 133.33, "reps": 10, "weight": 100, "performedAt": "2026-10-11T11:00:00Z", "date": "2026-10-11" } },
  "current":  { "from": "2026-12-01", "to": "2026-12-17", "records": { … } },
  "previous": { "from": "2026-11-01", "to": "2026-11-30", "records": { … } },
  "change":   { "maxWeight": 5, "maxVolume": -40, "bestEstimated1RM": 2.5 } },
  "message": null }
```
- A period with no sets has `records: null`, and `change` is `null` for that metric. An exercise the client never logged, or one that doesn't exist, returns `200` with every record `null` and `message: "No sets logged for this exercise"`, not `404`. For a name that matches no exercise at all, `exercise` is `null`.
- **Epley:** `weight × (1 + reps/30)`, applied to every set including 1-rep sets, so a 1-rep set's estimated 1RM is 3.3% above its weight. The README notes this.
- **Record values:** `weight` is presented like history (unchanged when the unit matches the stored one). `maxWeight.value` equals that weight. Volume and estimated 1RM values are converted from the stored kg metric, `round2(fromKg(value_kg, unit))`, never multiplied from an already rounded weight.
- **Bodyweight sets** (weight 0) count like any other: an exercise only ever logged at 0 has records of 0 for every metric. The README notes this.

**`GET /exercises`**: lists the catalog (optional `search`, a text field per §6.6, and `muscleGroup` with the same validation as history), so clients can discover names. Each exercise carries its group codes.

**`GET /muscle-groups`**: lists every group as `{ "data": [ { "code": "chest", "name": "Chest" } ] }`, ordered by name, so clients can build a picker and show display names.

**`GET /health`**: liveness and database check, in the standard `@nestjs/terminus` shape (not the `data` envelope). `200` when every check is up; `503` with the same shape when one is down (`error.database.message: "Database unreachable"`), so load balancers and orchestrators see an unhealthy instance rather than a server error. Driver errors are logged, never returned.

### 6.6 Errors and validation

- `ZodValidationPipe` validates params, query and body against per-route schemas. On failure it throws a domain `ValidationError` carrying Zod's issues.
- Every error code and client-facing message lives in `src/common/api-messages.ts` (`ERROR_CODES`, `MESSAGES`); status numbers use Nest's `HttpStatus`, and every route declares its success status with `@HttpCode`.
- Every validation rule has its own message naming the field: `entries is required`, `reps must be a whole number from 1 to 1000`, `exerciseName must not be blank`, `limit must be given only once` for a repeated query parameter, `Request body must be a JSON object`. Zod's generic wording is never returned. A malformed day reports only its own error, never a second, false range error.
- **Text fields** (`name`, `exerciseName`, and the `exercise` and `search` filters) share one rule (`textField` in `src/common/fields.ts`): trimmed, 1 to the field's maximum length, at least one visible character (whitespace, zero-width and other format characters alone count as blank), and no control characters or lone UTF-16 surrogates. This keeps NUL, which Postgres `text` cannot store, from reaching the database as a `500`. As a backstop, the filter answers Postgres's invalid-text errors (`22021`, `22P05`) with `400`.
- A global exception filter maps everything to one shape:
```json
{ "statusCode": 400, "error": "VALIDATION_ERROR", "message": "Request validation failed",
  "details": [ { "path": "entries[2].sets[0].weight", "code": "too_small", "message": "weight must be 0 or more" } ],
  "requestId": "…" }
```
- Error codes: `400 VALIDATION_ERROR` (including unsupported unit, unknown muscle group, invalid timezone, non-UTC, future or pre-2000 `performedAt`, invalid text, malformed JSON, a body that can't be decompressed, a bad cursor or one from different filters, an invalid `Idempotency-Key`), `404 NOT_FOUND` (unknown routes and unknown users), `409 CONFLICT` (creating a user whose id exists; an `Idempotency-Key` reused with a different body), `413 PAYLOAD_TOO_LARGE` (body over 1 MB), `415 UNSUPPORTED_MEDIA_TYPE` (a charset other than UTF-8, or a `Content-Encoding` other than gzip, deflate, br or identity), `500 INTERNAL_ERROR` (no stack trace leaked; full error logged), `503 SERVICE_UNAVAILABLE` (the database timed out or can't be reached; sent with `Retry-After: 5`).
- Framework and body-parser errors are answered with fixed messages from `MESSAGES`; a library's own message (such as a zlib error) is never returned.
- Validation failures are logged as described in key decision 6 (§5).
- **Database unavailable** ([0006](../../engineering/0006-database-timeouts.md)): the filter answers `503 SERVICE_UNAVAILABLE` with `Retry-After: 5` and a fixed message when `isDatabaseUnavailable` (`src/database/pg-errors.ts`) recognizes the error: SQLSTATEs `57014` (statement timeout), `57P01`–`57P03`, `53300`, `25P03` and class `08`; socket errors (`ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND` and similar, also inside an `AggregateError`); and the pg and pg-pool timeout errors that carry no code (`timeout exceeded when trying to connect`, `Connection terminated due to connection timeout`, `Connection terminated unexpectedly`, `Query read timeout`). It looks through Drizzle's `cause` chain. Every other database error stays `500`. A `503` is logged once at `error` as `database_unavailable` with the request id and the code.

### 6.7 Concurrency

- Logging is insert-only. Two simultaneous requests for the same user and exercise each insert their own rows in their own transactions; neither is lost and there is nothing to lock.
- The only shared rows are a new exercise, protected by the unique constraint plus `ON CONFLICT DO NOTHING` (§6.4), and a new user, protected by the primary key (the losing create gets `409`). Concurrent `PATCH`es to one user are last-write-wins.
- An integration test fires concurrent bulk logs that create the same new exercise, then asserts one exercise row, all entries saved, and no errors.
- A retried request without an `Idempotency-Key` creates duplicates; with one, it is saved once (§6.5, [0004](../../engineering/0004-idempotent-logging.md)). The key row is the first insert in the logging transaction, so a concurrent request with the same key waits on the primary key until the first commits, then replays its response.

### 6.8 Performance at 50k+ entries

- History: keyset pagination on `(user_id[, exercise_id], performed_at DESC, id DESC)`. Day filters become constant UTC bounds (§6.5), so they stay on the index. The benchmark includes filters matching several exercises (`exercise=bench`, `muscleGroup=chest`) at page 1 and page 100.
- Each request loads the user once by primary key to get the timezone.
- PRs: three `LIMIT 1` queries per period on `(user_id, exercise_id, performed_at) INCLUDE (…)`. The index holds every column they read, so they are index-only scans over one user's sets for one exercise, never a whole history. The seed ends with `VACUUM ANALYZE` so the visibility map allows index-only scans.
- `scripts/seed.ts` creates one user (timezone `Asia/Ho_Chi_Minh`) with 50,000 entries (about 150k sets) across catalog exercises. `scripts/bench.ts` times the main queries. The README reports the timings and `EXPLAIN ANALYZE` output showing index use.

### 6.9 Production readiness

- **Docker:** multi-stage `Dockerfile`; `docker-compose.yml` with `postgres` (healthcheck) and `app`. The app runs migrations (under a Postgres advisory lock, so instances starting together don't race), then syncs the catalog, then starts. Compose also creates a demo client, `demo-client` (`SEED_DEMO_USER=true`, read only by the entrypoint), so the API can be tried straight away. `docker compose up` is enough.
- **Config:** `@nestjs/config`, with the environment validated by a Zod schema at boot (fail fast). Settings: `DATABASE_URL`, `PORT`, `LOG_LEVEL`, `EXERCISE_CATALOG_PATH`, and the database pool settings below. There is no server timezone setting; every day calculation uses the user's timezone.
- **Database timeouts** ([0006](../../engineering/0006-database-timeouts.md)): `DB_POOL_MAX` (10), `DB_STATEMENT_TIMEOUT_MS` (5000, PostgreSQL `statement_timeout`), `DB_CONNECTION_TIMEOUT_MS` (3000, waiting for a free or new connection) and `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` (10000). The client-side `query_timeout` is the statement timeout + 1 s, for a database that can't answer at all. Timeouts take `0` (off) to 600000. Migrations use their own client with no timeout; the seed and bench scripts turn the statement timeout off unless it is set.
- **Logging:** `nestjs-pino`, JSON to stdout, a request id on every line (taken from `x-request-id` or generated).
- Graceful shutdown hooks; `/health` via `@nestjs/terminus`.
- **CI/CD:** a GitHub Actions workflow runs on every pull request and push to `main`: format, lint, build, unit tests with coverage, every integration test against PostgreSQL 17 (Testcontainers), and a smoke test of the real image through `docker compose` plus the k6 smoke profile. After a push to `main` passes, the image is pushed to GHCR as `sha-<short sha>` and `latest` (see `docs/engineering/0005`).

### 6.10 Testing

- **Unit (no DB):** unit conversion and round-trip, Epley/volume/max calculations, tie-breaking, name normalization, cursor encode/decode (and rejection when the filters differ), idempotency body hashing (key order doesn't matter), instant → local day in several timezones, "today" per timezone, the period resolver for this month vs last month (fixed `Clock`, including January → December of the previous year and month-length edges), and Zod schemas for every invalid-input case in §6.5–6.6 with its exact message (including offsets and future `performedAt`, invalid timezones, invalid text, repeated query parameters and weight decimals), and the exception filter for every body-parser error type; env validation of the database settings and the pool config they produce; which database errors count as unavailable, including real errors from the `pg` driver against local sockets (refused, dropped and timed-out connections), and the filter's `503` with `Retry-After`.
- **Integration (real Postgres via Testcontainers):** each endpoint end to end. Covers user create/get/update and `409`/`404`, unknown users on every workout route, day boundaries by user timezone (a workout at 23:00 UTC counts for the next local day in Ho Chi Minh), history following a timezone change, bulk all-or-nothing rollback, mixed units, partial-match filters, muscle group filter (and `400` for an unknown group), catalog sync (links replaced, removed groups deleted, invalid config refused), `GET /muscle-groups`, cursor walk with no duplicates or gaps, empty results with message, PR comparison, concurrent writes, idempotent replays (same key replays, different body `409`, concurrent requests with one key save once, keys scoped per user), `GET /exercises` hiding exercises clients typed in, alias-aware history search, a cursor reused with other filters, the `data` envelope on every endpoint, the error shape, NUL in every text input returning `400`, unsupported charsets and encodings returning `415`, and `/health` returning `200` and `503`; and database timeouts: the session settings on every connection, a query waiting on a lock past the statement timeout, a used-up pool, each answered `503` with `Retry-After` and recovering, a timed-out log saving nothing, and the driver's own `Query read timeout`.
- Test design over coverage: each test names the behavior it protects.

### 6.11 Documentation

- `README.md`: architecture diagram (Mermaid), setup, a quick start that begins by creating a user (or using `demo-client`) and explains that a workout's day is sent as the `performedAt` instant, API reference with error codes, schema and indexing rationale (including the muscle group tables, see `docs/engineering/0003`), timezone strategy and its trade-offs (summarizing `docs/engineering/0001` and `0002`), performance numbers, trade-offs and changes at scale.
- `AI_WORKFLOW.md`: how AI tools were used to build the service: which tools and for what, cases where AI output was wrong or suboptimal and how it was fixed, suggestions that were rejected and why, and the prompting approach. Written from notes kept during the work.
- Small, meaningful commits throughout.

## 7. Further decisions

1. **Drizzle ORM + `pg`** for typed SQL and migrations, rather than Prisma (weak on `numeric`, generated columns and hand-tuned queries) or TypeORM (heavier, decorator-based).
2. **PR endpoint takes `?exercise=<name>`**, not an id in the path, so clients can call it with the name they logged.
3. **Unknown or never-logged exercise returns 200 with null records**, consistent with "no data is not an error".
4. **Default comparison is this month to date vs all of last month**, not the same number of days.
5. **Epley is applied to 1-rep sets too**, so their estimated 1RM is 3.3% above the weight lifted; the README documents this.
6. **Validation limits:** reps 1–1000, weight 0–1000 kg-equivalent with at most 1 decimal place, 1–50 sets, 1–100 entries, `performedAt` from 2000-01-01 to 5 minutes in the future, text fields with at least one visible character and no control characters.
7. **Vitest** (the NestJS 12 default) for tests, with Testcontainers for Postgres, and **oxlint** for linting. NestJS 12 packages are ESM only, so the project is ESM; Jest would need experimental VM modules or a transform layer to load them.
8. **Shared exercise rows, curated list.** Exercises are global rows, but `GET /exercises` lists only those from the config file (`in_catalog`); exercises a client typed in stay out of the shared list.
9. **Users have no delete endpoint**, matching entries, which can't be deleted either.
10. **Cursors are bound to their filters** by a hash, so a cursor reused with different filters is a `400`, not a silently wrong page.
11. **Date pickers send local noon**, so date-only entries keep their day across timezone changes of up to 12 hours.

## 8. Left to implementation

File layout inside modules, exact log field names, Mermaid diagram details and seed data distribution. Error message wording is kept in `src/common/api-messages.ts`.
