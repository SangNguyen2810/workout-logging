# Workout Logging API — Design

Status: approved · 2026-12-17

## 1. Intent

Coaches on a fitness coaching platform build workout programs for their clients and need to see how each client is progressing. This service is the backend for that: client apps log the exercises and sets a client performed, coaches browse a client's training history, and both see personal records (PRs) and how they moved from one period to the next.

The service has to stay fast for clients with years of history, accept weights in whichever unit the client trains in, and let the product team change exercise metadata (such as muscle groups) without a code release.

## 2. Goals, non-goals, anti-goals

**Goals**
- Log workouts in bulk (several exercises per request); kg and lb, normalized to kg and stored alongside the original.
- History filtered by partial exercise name, date range and muscle group; returned in a requested unit; cursor-paginated.
- PRs per user and exercise: heaviest set, highest-volume set, best Epley 1RM, each with its date; this period vs a previous one.
- Bad input is rejected with clear, field-level errors in one consistent shape; empty results are not errors.
- Fast with 50,000+ entries per user, verified with a seed script and measured timings.
- `docker compose up` runs the service and its database locally.

**Non-goals**: authentication (handled upstream; userId is a path parameter), editing or deleting entries, a user table, a UI, request idempotency keys (listed under "at scale").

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
2. **Dates are calendar days.** `date` is a local `YYYY-MM-DD` stored as a Postgres `DATE`, with no time and no timezone. A workout logged for Monday is always Monday.
3. **"This month vs last month" is counted from the server's current local date.** The timezone comes from config `APP_TIMEZONE` (an IANA name, falling back to the system timezone), because Docker containers default to UTC.
4. **Bulk logging is all-or-nothing:** one transaction; any invalid entry rejects the whole request with field-level errors.
5. **Validation uses Zod** in our own `ZodValidationPipe` on NestJS 12.
6. **Rejected requests are logged** as one structured `warn` line per request: event `validation_failed`, `userId`, method and route, and each issue's path and code. The raw body is not logged.

## 6. Design

### 6.1 Architecture

```
HTTP ─▶ Controller ─▶ ZodValidationPipe ─▶ Service ─▶ Repository (Drizzle) ─▶ PostgreSQL
                                             │
                                  UnitConverter · ExerciseCatalog · Clock
```

NestJS modules:
- `workouts`: logging and history.
- `personal-records`: PR queries and comparison.
- `exercises`: the catalog, synced from a config file at startup.
- `units`: the unit registry and conversion.
- `common`: Zod pipe, global exception filter, logging, `Clock`.
- `database`: Drizzle client and migrations.
- `health`: `/health`, with a database check.

Services depend on injected interfaces (`UnitConverter`, `ExerciseCatalog`, `Clock`, repositories), so unit tests use fakes and need no database.

### 6.2 Data model

```sql
exercises (
  id              bigint identity PK,
  name            text NOT NULL,             -- display name, first spelling seen
  normalized_name text NOT NULL UNIQUE,      -- lower(trim(collapse spaces))
  muscle_groups   text[] NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
)
-- GIN index on muscle_groups; pg_trgm GIN index on normalized_name

workout_entries (
  id           bigint identity PK,
  user_id      text NOT NULL,
  exercise_id  bigint NOT NULL REFERENCES exercises,
  performed_on date NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
)
-- (user_id, performed_on DESC, id DESC)                  history, no exercise filter
-- (user_id, exercise_id, performed_on DESC, id DESC)     history filtered by exercise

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
  performed_on date NOT NULL,
  UNIQUE (entry_id, set_number)
)
-- (entry_id)                                     load sets for a history page
-- (user_id, exercise_id, performed_on)           PR queries over a date range
```

Notes:
- **One entry is one exercise on one date.** Logging the same exercise twice on one day makes two entries. Both are real.
- `unit` is plain text, not a DB enum or CHECK, so adding `stone` needs no migration.
- `numeric` keeps the original weight exact. If the requested unit equals the stored unit, the original value is returned unchanged, with no conversion drift.
- `user_id` is validated as 1–64 characters of `[A-Za-z0-9_-]`. There is no users table.

### 6.3 Units

A single registry is the only place units are defined:

```ts
export const UNITS = { kg: { toKg: 1 }, lb: { toKg: 0.45359237 } } as const;
```

The Zod unit enum, conversion (`toKg`, `fromKg`), the `unit` query parameter and the README list all derive from it. **Adding stone is one line** (`stone: { toKg: 6.35029318 }`), plus a test. API output is rounded to 2 decimals; storage is not rounded.

### 6.4 Exercise catalog and muscle groups

- `config/exercises.json` maps exercise names (with aliases) to muscle groups, e.g. `{ "name": "Bench Press", "aliases": ["Barbell Bench Press"], "muscleGroups": ["chest", "triceps"] }`. Its path is configurable with `EXERCISE_CATALOG_PATH`.
- At startup the catalog is upserted into `exercises`. Editing muscle groups means editing the file and restarting; no code changes.
- Names are matched after normalizing (lowercase, trimmed, internal spaces collapsed), so "Bench Press" and " bench  press" are the same exercise. Aliases resolve to their canonical exercise.
- **An exercise not in the catalog is still accepted**: it is created with no muscle groups. It then appears in name searches, but not in muscle group filters.
- **Concurrent creation** of the same new exercise: `INSERT … ON CONFLICT (normalized_name) DO NOTHING`, then select. The unique constraint guarantees one row.

### 6.5 Endpoints

All responses are JSON. Weights in responses carry their unit.

**`POST /users/:userId/workouts`**: bulk log
```json
{ "entries": [
  { "date": "2026-12-17", "exerciseName": "Bench Press",
    "sets": [ { "reps": 5, "weight": 100, "unit": "kg" }, { "reps": 8, "weight": 185, "unit": "lb" } ] }
] }
```
- Rules: 1–100 entries; each needs a valid `date` (real calendar date, not later than today + 1 day, to allow for timezones); a non-empty `exerciseName` (≤ 100 characters); 1–50 sets. Each set needs integer `reps` from 1 to 1000; `weight` ≥ 0 and ≤ 1000 kg-equivalent (0 allows bodyweight); and a `unit` from the registry. Sets in one entry may mix units.
- `201` returns the created entries in the history shape (below), with ids.
- All entries are written in one transaction, using multi-row inserts (one for entries, one for sets).

**`GET /users/:userId/workouts`**: history
- Query: `exercise` (partial, case-insensitive; `%` and `_` escaped), `muscleGroup`, `from`, `to` (inclusive dates), `unit` (default: the unit as entered), `limit` (1–100, default 20), `cursor`.
- Order: `performed_on DESC, id DESC`. The cursor is opaque base64url of `(performed_on, id)`. The query is a keyset query, so it is equally fast on page 1 and page 2,000.
- Exercise and muscle group filters resolve first to a set of exercise ids (the catalog is small), then `exercise_id = ANY($ids)` on the indexed entries.
```json
{ "data": [ { "id": "123", "date": "2026-12-17",
    "exercise": { "id": "4", "name": "Bench Press", "muscleGroups": ["chest","triceps"] },
    "sets": [ { "setNumber": 1, "reps": 5, "weight": 100, "unit": "kg" } ] } ],
  "pagination": { "limit": 20, "nextCursor": "…", "hasMore": true },
  "message": null }
```
- With no matches: `200`, `data: []`, `message: "No workouts found for the given filters"`.

**`GET /users/:userId/personal-records`**: PRs
- Query: `exercise` (required; exact match after normalizing, aliases resolved), `unit` (default `kg`), and optionally `from`/`to` with `compareFrom`/`compareTo`.
- **Default with no dates:** `current` = this calendar month (1st → today), `previous` = all of last calendar month, both by `APP_TIMEZONE`.
- With `from`/`to` only: `current` is that range and there is no comparison. `compareFrom`/`compareTo` must be given together, and only alongside `from`/`to`.
- `allTime` is always included.
- Each PR is computed with `ORDER BY <metric> DESC, performed_on ASC, id ASC LIMIT 1` on the denormalized sets index. **Ties go to the earliest date**: the date the record was first reached.
```json
{ "exercise": { "id": "4", "name": "Bench Press" }, "unit": "kg",
  "allTime":  { "maxWeight": { "value": 120, "reps": 1, "weight": 120, "date": "2026-11-02" },
                "maxVolume": { "value": 1000, "reps": 10, "weight": 100, "date": "2026-10-11" },
                "bestEstimated1RM": { "value": 133.33, "reps": 10, "weight": 100, "date": "2026-10-11" } },
  "current":  { "from": "2026-12-01", "to": "2026-12-17", "records": { … } },
  "previous": { "from": "2026-11-01", "to": "2026-11-30", "records": { … } },
  "change":   { "maxWeight": 5, "maxVolume": -40, "bestEstimated1RM": 2.5 },
  "message": null }
```
- A period with no sets has `records: null`, and `change` is `null` for that metric. An exercise the client never logged, or one that doesn't exist, returns `200` with every record `null` and `message: "No sets logged for this exercise"`, not `404`.
- **Epley:** `weight × (1 + reps/30)`, applied to every set including 1-rep sets, so a 1-rep set's estimated 1RM is 3.3% above its weight. The README notes this.

**`GET /exercises`**: lists the catalog (optional `search`, `muscleGroup`), so clients can discover names.

**`GET /health`**: liveness and database check.

### 6.6 Errors and validation

- `ZodValidationPipe` validates params, query and body against per-route schemas. On failure it throws a domain `ValidationError` carrying Zod's issues.
- A global exception filter maps everything to one shape:
```json
{ "statusCode": 400, "error": "VALIDATION_ERROR", "message": "Request validation failed",
  "details": [ { "path": "entries[2].sets[0].weight", "code": "too_small", "message": "Weight must be ≥ 0" } ],
  "requestId": "…" }
```
- Error codes: `400 VALIDATION_ERROR` (including unsupported unit, malformed JSON, bad cursor), `404 NOT_FOUND` (unknown routes), `413 PAYLOAD_TOO_LARGE` (body over 1 MB), `500 INTERNAL_ERROR` (no stack trace leaked; full error logged).
- Validation failures are logged as described in §5.6.

### 6.7 Concurrency

- Logging is insert-only. Two simultaneous requests for the same user and exercise each insert their own rows in their own transactions; neither is lost and there is nothing to lock.
- The only shared row is a new exercise, protected by the unique constraint plus `ON CONFLICT DO NOTHING` (§6.4).
- An integration test fires concurrent bulk logs that create the same new exercise, then asserts one exercise row, all entries saved, and no errors.
- A retried request creates duplicates. Idempotency keys are documented as an at-scale addition.

### 6.8 Performance at 50k+ entries

- History: keyset pagination on `(user_id[, exercise_id], performed_on DESC, id DESC)`.
- PRs: three `LIMIT 1` queries per period on `(user_id, exercise_id, performed_on)`. They read only one user's sets for one exercise, never a whole history.
- `scripts/seed.ts` generates one user with 50,000 entries (about 150k sets) across catalog exercises. `scripts/bench.ts` times the main queries. The README reports the timings and `EXPLAIN ANALYZE` output showing index use.

### 6.9 Production readiness

- **Docker:** multi-stage `Dockerfile`; `docker-compose.yml` with `postgres` (healthcheck) and `app`. The app runs migrations, then syncs the catalog, then starts. `docker compose up` is enough.
- **Config:** `@nestjs/config`, with the environment validated by a Zod schema at boot (fail fast). Settings: `DATABASE_URL`, `PORT`, `APP_TIMEZONE`, `LOG_LEVEL`, `EXERCISE_CATALOG_PATH`.
- **Logging:** `nestjs-pino`, JSON to stdout, a request id on every line (taken from `x-request-id` or generated).
- Graceful shutdown hooks; `/health` via `@nestjs/terminus`.

### 6.10 Testing

- **Unit (no DB):** unit conversion and round-trip, Epley/volume/max calculations, tie-breaking, name normalization, cursor encode/decode, the period resolver for this month vs last month (fixed `Clock`, including January → December of the previous year and month-length edges), and Zod schemas for every invalid-input case in §6.5–6.6.
- **Integration (real Postgres via Testcontainers):** each endpoint end to end. Covers bulk all-or-nothing rollback, mixed units, partial-match filters, muscle group filter, cursor walk with no duplicates or gaps, empty results with message, PR comparison, concurrent writes, and the error shape.
- Test design over coverage: each test names the behavior it protects.

### 6.11 Documentation

- `README.md`: architecture diagram (Mermaid), setup, API reference with error codes, schema and indexing rationale, timezone strategy and its trade-offs, performance numbers, trade-offs and changes at scale.
- `AI_WORKFLOW.md`: how AI tools were used to build the service: which tools and for what, cases where AI output was wrong or suboptimal and how it was fixed, suggestions that were rejected and why, and the prompting approach. Written from notes kept during the work.
- Small, meaningful commits throughout.

## 7. Further decisions

1. **Drizzle ORM + `pg`** for typed SQL and migrations, rather than Prisma (weak on `numeric`, generated columns and hand-tuned queries) or TypeORM (heavier, decorator-based).
2. **PR endpoint takes `?exercise=<name>`**, not an id in the path, so clients can call it with the name they logged.
3. **Unknown or never-logged exercise returns 200 with null records**, consistent with "no data is not an error".
4. **Default comparison is this month to date vs all of last month**, not the same number of days.
5. **Epley is applied to 1-rep sets too**, so their estimated 1RM is 3.3% above the weight lifted; the README documents this.
6. **Validation limits:** reps 1–1000, weight 0–1000 kg-equivalent, 1–50 sets, 1–100 entries, dates no later than tomorrow.
7. **Jest** (the NestJS default) for tests, with Testcontainers for Postgres.
8. **Global exercise catalog**, shared by all users. Free-text exercises from one user become visible in `/exercises`.

## 8. Left to implementation

File layout inside modules, exact log field names, Mermaid diagram details, seed data distribution, and the wording of error messages.
