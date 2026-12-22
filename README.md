# Workout logging service

Backend for a fitness coaching platform. Clients log their workouts (exercise, sets, reps, weight), coaches browse a client's training history, and both see personal records and how they changed between two periods.

Built with NestJS 12 (TypeScript, strict), PostgreSQL 17, Drizzle ORM and Zod 4.

- **Bulk logging:** up to 100 entries per request, saved all-or-nothing. Sets can mix kg and lb. Retries are safe with an `Idempotency-Key`.
- **History:** newest first, filtered by exercise name, muscle group and local day range, with cursor pagination that stays fast at any depth.
- **Personal records:** max weight, max volume (weight × reps) and best estimated 1RM. All-time, plus this month vs last month or any two ranges you choose, in kg or lb.
- **Per-client timezones:** a workout's day is the client's local day, computed from the stored UTC moment.

Contents: [Architecture](#architecture) · [Running locally](#running-locally) · [Configuration](#configuration) · [API reference](#api-reference) · [Data model and indexing](#data-model-and-indexing) · [Timezone strategy](#timezone-strategy) · [Concurrency](#concurrency) · [Timeouts](#timeouts) · [Performance](#performance) · [Design decisions and trade-offs](#design-decisions-and-trade-offs) · [What would change at scale](#what-would-change-at-scale) · [Testing](#testing)

## Architecture

```mermaid
flowchart LR
    Client([Client app]) -->|HTTP JSON| MW[Request id middleware<br/>JSON body parser, 1 MB]
    MW --> C[Controllers]
    C --> P[ZodValidationPipe]
    P --> S[Services]
    S --> R[Repositories<br/>Drizzle]
    R --> DB[(PostgreSQL 17)]
    S -.-> U[UnitConverter]
    S -.-> X[ExerciseCatalogService]
    S -.-> K[Clock]
    C -. errors .-> F[AllExceptionsFilter<br/>one error shape]
    CFG[[config/exercises.json]] -->|sync at startup,<br/>advisory lock| X
```

| Module | Responsibility |
| --- | --- |
| `users` | Create, read and update clients (name, timezone). |
| `workouts` | Bulk logging with idempotency keys, and history. |
| `personal-records` | Records per exercise and the period comparison. |
| `exercises` | The exercise catalog and muscle groups, synced from `config/exercises.json`. `GET /exercises`, `GET /muscle-groups`. |
| `units` | The unit registry (`kg`, `lb`) and conversion. Adding a unit is one line. |
| `common` | Validation pipe, shared field rules, every error code and message (`api-messages.ts`), exception filter, request ids, cursors, date helpers, `Clock`. |
| `database` | Drizzle schema, connection pool and its timeouts, migrations. |
| `health` | `GET /health` with a database check: `200` when up, `503` when the database is unreachable. |

Services depend on injected collaborators (repositories, `UnitConverter`, `ExerciseCatalogService`, `Clock`), so unit tests run with fakes and no database. Startup order in the container: run migrations (under an advisory lock), sync the catalog, then accept requests.

## Running locally

### With Docker (recommended)

Requires Docker with Compose.

```bash
docker compose up --build
```

This starts PostgreSQL 17 and the service on `http://localhost:3000`. The container applies migrations, syncs the exercise catalog and creates a demo client, `demo-client`, so you can try the API straight away. Data is kept in the `postgres-data` volume. `docker compose down -v` removes it.

```bash
curl -s localhost:3000/health
# {"status":"ok","info":{"database":{"status":"up"}},"error":{},"details":{"database":{"status":"up"}}}
```

### Quick start

Every workout belongs to a client, so create one first (or use `demo-client`). Send the device's IANA timezone. It decides which local day each workout falls on.

```bash
curl -s -X POST localhost:3000/users \
  -H 'content-type: application/json' \
  -d '{"id":"client-42","name":"Lan Nguyen","timezone":"Asia/Ho_Chi_Minh"}'
```

Log a session. `performedAt` is the moment the workout happened, in UTC. 23:00 UTC on 16 December is 06:00 on 17 December in Ho Chi Minh City, so the response puts it on `2026-12-17`:

```bash
curl -s -X POST localhost:3000/users/client-42/workouts \
  -H 'content-type: application/json' \
  -H 'Idempotency-Key: 7f3c2a10-session-1' \
  -d '{"entries":[
        {"performedAt":"2026-12-16T23:00:00Z","exerciseName":"Bench Press",
         "sets":[{"reps":5,"weight":100,"unit":"kg"},{"reps":8,"weight":185,"unit":"lb"}]},
        {"performedAt":"2026-12-16T23:40:00Z","exerciseName":"barbell squat",
         "sets":[{"reps":5,"weight":140,"unit":"kg"}]}]}'
```

Then read it back:

```bash
curl -s 'localhost:3000/users/client-42/workouts?exercise=bench&unit=kg'
curl -s 'localhost:3000/users/client-42/personal-records?exercise=Bench%20Press'
```

### Without Docker

Requires Node.js 22+ and a PostgreSQL 17 database. The compose `postgres` service works for the database.

```bash
npm ci
docker compose up -d postgres                      # or point DATABASE_URL at your own database
cp .env.example .env
npm run build
node --env-file=.env dist/database/migrate.js
node --env-file=.env dist/database/seed-demo-user.js   # optional: creates demo-client
npm start                                          # reads .env; human-readable logs
```

## Configuration

The environment is validated at startup. An invalid value stops the service with every bad key listed.

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | (required) | PostgreSQL connection string. |
| `PORT` | `3000` | HTTP port. |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent`. |
| `EXERCISE_CATALOG_PATH` | `config/exercises.json` | Exercise catalog and muscle groups, synced at startup. |
| `DB_POOL_MAX` | `10` | Most database connections the service opens (1–100). |
| `DB_STATEMENT_TIMEOUT_MS` | `5000` | Longest a query may run before PostgreSQL cancels it. The client stops waiting 1 s later. `0` turns both off. |
| `DB_CONNECTION_TIMEOUT_MS` | `3000` | Longest a request waits for a free connection, or for a new one to open. `0` waits without limit. |
| `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | `10000` | Longest a transaction may sit idle before PostgreSQL ends its session. `0` turns it off. |
| `NODE_ENV` | `development` | `production` logs JSON lines. Anything else logs human-readable lines. |
| `SEED_DEMO_USER` | `false` | Read only by the container entrypoint: creates `demo-client` at startup. Compose sets it to `true`. |

Timeouts accept at most `600000` (10 minutes). There is no server timezone setting. Every day calculation uses the client's own timezone.

## API reference

- Every success response puts its payload under `data`, with `message` beside it on endpoints that have one. `/health` keeps the standard health check shape: `200` when the database is up, `503` in the same shape when it is down.
- Every instant is UTC ISO 8601 ending in `Z`. Every `date`, `from`, `to`, `compareFrom` and `compareTo` is a local `YYYY-MM-DD` day in the client's timezone. Day ranges are inclusive.
- Weights always come with their unit. Output is rounded to 2 decimals. Storage is not rounded.
- Every response carries an `x-request-id` header. Send your own `x-request-id` to have it used in logs and errors.

The examples below are real responses, formatted for reading. They were recorded on 2026-12-20 after the quick start above, plus one more session on 2026-11-20 (Bench Press 97.5 kg × 3 and 80 kg × 10).

### Clients

| Method and path | Description |
| --- | --- |
| `POST /users` | Create a client. `201`, or `409` if the id exists. |
| `GET /users/:userId` | Read a client. `200` or `404`. |
| `PATCH /users/:userId` | Change `name` and/or `timezone` (at least one). `200` or `404`. |

Fields: `id` is required, 1–64 characters of `A-Z a-z 0-9 _ -`. `name` is optional, a text field of 1–100 characters (see [Errors](#errors)). `timezone` is optional, an IANA name such as `Asia/Ho_Chi_Minh` (the default) or `Europe/Berlin`. Raw offsets like `+07:00` are rejected. Clients can't be deleted.

```json
POST /users  {"id":"client-42","name":"Lan Nguyen","timezone":"Asia/Ho_Chi_Minh"}

201
{
  "data": {
    "id": "client-42",
    "name": "Lan Nguyen",
    "timezone": "Asia/Ho_Chi_Minh",
    "createdAt": "2026-12-20T08:38:57.661Z",
    "updatedAt": "2026-12-20T08:38:57.661Z"
  }
}
```

Changing a client's timezone changes which local day every past and future workout falls on. Nothing is migrated, because only the UTC moment is stored.

### Log workouts: `POST /users/:userId/workouts`

```json
{
  "entries": [
    {
      "performedAt": "2026-12-16T23:00:00Z",
      "exerciseName": "Bench Press",
      "sets": [
        { "reps": 5, "weight": 100, "unit": "kg" },
        { "reps": 8, "weight": 185, "unit": "lb" }
      ]
    }
  ]
}
```

| Field | Rule |
| --- | --- |
| `entries` | 1–100 entries. One entry is one exercise at one moment. |
| `performedAt` | Strict UTC: `YYYY-MM-DDTHH:mm:ss[.SSS]Z`. Offsets are rejected. Not before `2000-01-01T00:00:00Z`, at most 5 minutes in the future. |
| `exerciseName` | A text field of 1–100 characters (see [Errors](#errors)). Matched case- and space-insensitively, aliases included (`barbell squat` is `Squat`). An unknown name is accepted as a new exercise with no muscle groups. |
| `sets` | 1–50 sets, numbered in the order sent. |
| `reps` | Integer, 1–1000. |
| `weight` | 0 up to the equivalent of 1000 kg, at most 1 decimal place (`102.5` is valid, `102.25` is not). 0 is a bodyweight set. |
| `unit` | `kg` or `lb`. Sets in one entry may mix units. The weight is stored exactly as entered. |

**Sending the day.** A workout's day isn't sent. It is derived from `performedAt` and the client's timezone. A client that has a real time sends that moment in UTC. A client that only has a day (a date picker) sends **local noon of that day, in UTC**. For Ho Chi Minh City (UTC+7), 17 December becomes `2026-12-17T05:00:00Z`. Noon keeps the entry on the same day even if the client later moves up to 12 hours away.

**All or nothing.** The request is one transaction. Any invalid entry rejects the whole request with a `400` listing every problem, and nothing is saved.

**Idempotency.** Send an optional `Idempotency-Key` header (1–255 visible ASCII characters, e.g. a UUID per logging attempt) and reuse it on retries:

- First request with a key: saved as usual. The `201` body is stored with the key.
- Same key, same body (object key order doesn't matter): the stored `201` body is returned byte for byte with the header `Idempotent-Replayed: true`. Nothing is saved again.
- Same key, different body: `409 CONFLICT`.
- Two concurrent requests with one key: the second waits for the first, then replays it.
- Keys are scoped per client.

Without the header, a retried request is saved twice.

`201` returns the created entries in the history shape:

```json
{
  "data": [
    {
      "id": "1",
      "performedAt": "2026-12-16T23:00:00.000Z",
      "date": "2026-12-17",
      "exercise": { "id": "1", "name": "Bench Press", "muscleGroups": ["chest", "shoulders", "triceps"] },
      "sets": [
        { "setNumber": 1, "reps": 5, "weight": 100, "unit": "kg" },
        { "setNumber": 2, "reps": 8, "weight": 185, "unit": "lb" }
      ]
    },
    {
      "id": "2",
      "performedAt": "2026-12-16T23:40:00.000Z",
      "date": "2026-12-17",
      "exercise": { "id": "22", "name": "Squat", "muscleGroups": ["core", "glutes", "hamstrings", "quads"] },
      "sets": [{ "setNumber": 1, "reps": 5, "weight": 140, "unit": "kg" }]
    }
  ]
}
```

### History: `GET /users/:userId/workouts`

| Query | Description |
| --- | --- |
| `exercise` | Partial, case-insensitive name match, aliases included. `bench` matches Bench Press, Incline Bench Press and Dumbbell Bench Press. |
| `muscleGroup` | A muscle group code from `GET /muscle-groups`. An unknown code is a `400` listing the valid ones. |
| `from`, `to` | Inclusive local days. |
| `unit` | `kg` or `lb` to convert every set. Default: each set in the unit it was entered in. |
| `limit` | 1–100, default 20. |
| `cursor` | `pagination.nextCursor` from the previous page. Only valid with the same filters, otherwise `400`. |

Order is newest first (`performedAt` descending, then id), so a day with two sessions lists them in the order they happened, latest first.

```json
GET /users/client-42/workouts?exercise=bench&unit=kg&limit=1

200
{
  "data": [
    {
      "id": "1",
      "performedAt": "2026-12-16T23:00:00.000Z",
      "date": "2026-12-17",
      "exercise": { "id": "1", "name": "Bench Press", "muscleGroups": ["chest", "shoulders", "triceps"] },
      "sets": [
        { "setNumber": 1, "reps": 5, "weight": 100, "unit": "kg" },
        { "setNumber": 2, "reps": 8, "weight": 83.91, "unit": "kg" }
      ]
    }
  ],
  "pagination": {
    "limit": 1,
    "nextCursor": "eyJwZXJmb3JtZWRBdCI6IjIwMjYtMTItMTZUMjM6MDA6MDAuMDAwWiIsImlkIjoxLCJmIjoiMmRjOWY3NmU0OGMyOGE2YyJ9",
    "hasMore": true
  },
  "message": null
}
```

No matches is not an error:

```json
GET /users/client-42/workouts?from=2025-01-01&to=2025-01-31

200
{
  "data": [],
  "pagination": { "limit": 20, "nextCursor": null, "hasMore": false },
  "message": "No workouts found for the given filters"
}
```

### Personal records: `GET /users/:userId/personal-records`

| Query | Description |
| --- | --- |
| `exercise` | Required. Exact name after normalizing, aliases included. |
| `unit` | `kg` (default) or `lb`. |
| `from`, `to` | The current period. Must be given together. |
| `compareFrom`, `compareTo` | The period to compare with. Must be given together, and only alongside `from`/`to`. |

- **No dates:** `current` is this calendar month up to today, `previous` is all of last month, both in the client's timezone.
- **`from`/`to` only:** `current` is that range, with no `previous` or `change`.
- **All four:** `current` against `previous`.
- `allTime` is always included.

Each period reports three records, each with the set that achieved it:

- `maxWeight`: heaviest weight lifted.
- `maxVolume`: highest weight × reps in one set.
- `bestEstimated1RM`: highest Epley estimate, `weight × (1 + reps / 30)`.

A tie goes to the earliest set, when the record was first reached. `change` is `current − previous` for each metric. A period with no sets has `records: null`, and its `change` values are `null`.

```json
GET /users/client-42/personal-records?exercise=Bench%20Press

200
{
  "data": {
    "exercise": { "id": "1", "name": "Bench Press" },
    "unit": "kg",
    "allTime": {
      "maxWeight": { "value": 100, "reps": 5, "weight": 100, "performedAt": "2026-12-16T23:00:00.000Z", "date": "2026-12-17" },
      "maxVolume": { "value": 800, "reps": 10, "weight": 80, "performedAt": "2026-11-20T01:00:00.000Z", "date": "2026-11-20" },
      "bestEstimated1RM": { "value": 116.67, "reps": 5, "weight": 100, "performedAt": "2026-12-16T23:00:00.000Z", "date": "2026-12-17" }
    },
    "current": {
      "from": "2026-12-01",
      "to": "2026-12-20",
      "records": {
        "maxWeight": { "value": 100, "reps": 5, "weight": 100, "performedAt": "2026-12-16T23:00:00.000Z", "date": "2026-12-17" },
        "maxVolume": { "value": 671.32, "reps": 8, "weight": 83.91, "performedAt": "2026-12-16T23:00:00.000Z", "date": "2026-12-17" },
        "bestEstimated1RM": { "value": 116.67, "reps": 5, "weight": 100, "performedAt": "2026-12-16T23:00:00.000Z", "date": "2026-12-17" }
      }
    },
    "previous": {
      "from": "2026-11-01",
      "to": "2026-11-30",
      "records": {
        "maxWeight": { "value": 97.5, "reps": 3, "weight": 97.5, "performedAt": "2026-11-20T01:00:00.000Z", "date": "2026-11-20" },
        "maxVolume": { "value": 800, "reps": 10, "weight": 80, "performedAt": "2026-11-20T01:00:00.000Z", "date": "2026-11-20" },
        "bestEstimated1RM": { "value": 107.25, "reps": 3, "weight": 97.5, "performedAt": "2026-11-20T01:00:00.000Z", "date": "2026-11-20" }
      }
    },
    "change": { "maxWeight": 2.5, "maxVolume": -128.68, "bestEstimated1RM": 9.42 }
  },
  "message": null
}
```

The 185 lb set is 83.91 kg. Its volume, 671.32, is computed from the exact stored weight, not from the rounded 83.91. An exercise the client never logged returns `200` with every record `null` and `message: "No sets logged for this exercise"`. If the name matches no exercise at all, `exercise` is also `null`.

### Exercises and muscle groups

| Method and path | Description |
| --- | --- |
| `GET /exercises` | The curated catalog. Optional `search` (partial name) and `muscleGroup` (validated like history). Exercises clients typed in themselves aren't listed. |
| `GET /muscle-groups` | Every muscle group as `{ code, name }`, ordered by name, for pickers and display names. |

```json
GET /exercises?muscleGroup=quads&search=squat

200
{
  "data": [
    { "id": "23", "name": "Front Squat", "muscleGroups": ["core", "glutes", "quads"] },
    { "id": "22", "name": "Squat", "muscleGroups": ["core", "glutes", "hamstrings", "quads"] }
  ],
  "message": null
}
```

Muscle groups: `back`, `biceps`, `calves`, `chest`, `core`, `forearms`, `full_body`, `glutes`, `hamstrings`, `quads`, `shoulders`, `triceps`. Both lists come from [`config/exercises.json`](config/exercises.json). Edit it and restart to change them; no code change or migration is needed.

### Errors

Every error has one shape:

```json
{
  "statusCode": 400,
  "error": "VALIDATION_ERROR",
  "message": "Request validation failed",
  "details": [
    { "path": "entries[0].performedAt", "code": "custom", "message": "performedAt must be a UTC timestamp like 2026-12-16T23:00:00Z" },
    { "path": "entries[0].sets[0].reps", "code": "too_small", "message": "reps must be a whole number from 1 to 1000" },
    { "path": "entries[0].sets[0].unit", "code": "invalid_value", "message": "Unit must be one of: kg, lb" }
  ],
  "requestId": "b937cd1d-1cdd-4e71-861a-458c67589882"
}
```

| Status | `error` | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | Any invalid field, query or header: an unsupported unit, an unknown muscle group, an invalid timezone, a non-UTC, future or pre-2000 `performedAt`, invalid text, a query parameter given twice, malformed JSON or a body that isn't a JSON object, a body that can't be decompressed, a bad cursor or one from other filters, an invalid `Idempotency-Key`. `details` lists every problem. |
| 404 | `NOT_FOUND` | Unknown client on any `/users/:userId/...` route, or an unknown route. |
| 409 | `CONFLICT` | Creating a client whose id exists. Reusing an `Idempotency-Key` with a different body. |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 1 MB. |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | A body in a charset other than UTF-8, or a `Content-Encoding` other than `gzip`, `deflate`, `br` or `identity`. |
| 500 | `INTERNAL_ERROR` | Unexpected failure. No internals are returned. The full error is logged with the request id. |
| 503 | `SERVICE_UNAVAILABLE` | The database timed out or can't be reached: a query ran past the statement timeout, no connection was free in time, or the database is down, restarting or out of connections. Sent with `Retry-After: 5`. Safe to retry; a log that failed this way saved nothing. See [Timeouts](#timeouts). |

Each `details` message names the field and the rule it broke, for example `entries is required`, `limit must be a whole number from 1 to 100` or `exercise must be given only once`. All messages are defined in [`src/common/api-messages.ts`](src/common/api-messages.ts).

**Text fields.** `name`, `exerciseName` and the `exercise` and `search` filters are trimmed and must contain at least one visible character: whitespace or zero-width characters alone count as blank. Control characters (including NUL) and invalid Unicode are rejected with `<field> must not contain control characters or invalid Unicode`.

Requests rejected with `400 VALIDATION_ERROR` are logged as one `warn` line (`validation_failed`) with the request id, route and each issue's path and code. Request bodies are never logged. Other client errors (`404`, `409`, `413`, `415`) get only the access log line every request gets. Unexpected failures (`500`) are also logged at `error` with the full error and the request id. A `503` is logged once at `error` as `database_unavailable`, with the request id and the SQLSTATE or socket code (for example `57014` or `ECONNREFUSED`).

## Data model and indexing

| Table | Holds |
| --- | --- |
| `users` | Clients: `id`, optional `name`, `timezone` (IANA, default `Asia/Ho_Chi_Minh`). |
| `exercises` | Shared exercise rows: display `name`, unique `normalized_name`, `in_catalog` for exercises from the config file. |
| `muscle_groups` | Lookup: `code` (`quads`) and display `name` (`Quadriceps`). |
| `exercise_muscle_groups` | Join table: which groups each exercise works. |
| `workout_entries` | One exercise at one moment: `user_id`, `exercise_id`, `performed_at timestamptz`. |
| `workout_sets` | Sets of an entry: `set_number`, `reps`, `weight` and `unit` as entered, `weight_kg`, plus generated `volume_kg` and `e1rm_kg`. |
| `idempotency_keys` | Per client: key, request hash, stored `201` body. |

- **Muscle groups are a lookup table plus a join table**, not a text array on the exercise. Foreign keys reject a typo like `quad`, each group has a display name the API can list, and the groups still change through the config file alone. See [0003](docs/engineering/0003-muscle-groups.md).
- **Weights are stored twice:** exactly as entered (`numeric` weight and unit) and normalized to kg. History in the entered unit returns the original value with no conversion drift. Records compare across units through `weight_kg`.
- **Generated columns.** `volume_kg = weight_kg × reps` and `e1rm_kg = weight_kg × (1 + reps / 30)` are computed by Postgres on write, so the formulas live in one place and records can be read straight from an index.
- **Sets copy `user_id`, `exercise_id` and `performed_at` from their entry.** Entries are never updated, so the copies can't drift. With them, record queries read one index and never join.
- **Units are plain text**, validated in the app against the unit registry, so adding a unit needs no migration.

| Index | Serves |
| --- | --- |
| `workout_entries (user_id, performed_at DESC, id DESC)` | History pages, day filters and filters matching several exercises. The cursor is an index condition, so page 100 costs the same as page 1. |
| `workout_entries (user_id, exercise_id, performed_at DESC, id DESC)` | History filtered to a single exercise. |
| `workout_sets UNIQUE (entry_id, set_number)` | Loading the sets of a history page, already in order. Also prevents duplicate set numbers. |
| `workout_sets (user_id, exercise_id, performed_at) INCLUDE (weight_kg, volume_kg, e1rm_kg, reps, weight, unit, id)` | Personal records. Every column the record queries read is in the index, so they are index-only scans over one client's sets for one exercise. |
| `exercises UNIQUE (normalized_name)` | Resolving exercise names when logging, and exact matches for records. |
| `exercises` trigram GIN on `normalized_name` (`pg_trgm`) | Partial `exercise` / `search` matching (`ILIKE '%…%'`). |
| `exercise_muscle_groups (muscle_group_id, exercise_id)` | Exercises for a muscle group filter. The primary key `(exercise_id, muscle_group_id)` serves the reverse: groups of an exercise. |
| `muscle_groups UNIQUE (code)` | Resolving a muscle group code. |
| `idempotency_keys PRIMARY KEY (user_id, key)` | Claiming a key and replaying it. |

The full schema is in [`src/database/schema.ts`](src/database/schema.ts) and the migrations in [`drizzle/`](drizzle/). The design spec has an ER diagram.

## Timezone strategy

- **Only the moment is stored.** `performed_at` is a `timestamptz`, and every stored time is one. There is no `DATE` column.
- **Each client has a timezone**, `Asia/Ho_Chi_Minh` by default. The server has none.
- **The local day is computed on read** from `performed_at` and the client's current timezone, in responses (`date`), day filters, "today" and "this month vs last month". A workout at 23:00 UTC is on the next day in Ho Chi Minh City (UTC+7).
- **Day filters stay on the indexes.** A local day range becomes constant UTC bounds in SQL, so `performed_at` is never wrapped in a function:

  ```sql
  performed_at >= ($from::timestamp AT TIME ZONE $tz)
  AND performed_at < (($to::date + 1)::timestamp AT TIME ZONE $tz)
  ```

  Postgres applies the timezone rules for those exact dates, so daylight saving time is handled.
- **Changing timezone** re-maps all history to the new local days at once, with no migration. Moving from Ho Chi Minh City to New York shows a workout from 06:00 on 17 December at 18:00 on 16 December. Entries logged from a date picker sit at local noon, so they keep their day across moves of up to 12 hours.
- **On the wire**, `performedAt` must be UTC with a `Z`. Offsets are rejected, so a client can't send an ambiguous local time by mistake.

The reasoning and the options considered are in [0001: date and time storage](docs/engineering/0001-date-time-storage.md) and [0002: `performedAt`](docs/engineering/0002-performed-at.md).

## Concurrency

- **Logging is insert-only.** Two simultaneous logs for the same client and exercise each insert their own rows in their own transactions. Neither is lost, and no rows are locked for update.
- **New exercises.** Two requests introducing the same exercise both run `INSERT … ON CONFLICT (normalized_name) DO NOTHING`, then read the row, so there is exactly one exercise. New names are inserted in sorted order, so two requests adding the same names in opposite orders can't deadlock. A stress test covers this.
- **New clients.** The primary key lets one of two concurrent creates win. The other gets `409`. Concurrent `PATCH`es are last-write-wins.
- **Retries.** The idempotency key row is the first write of the logging transaction. A concurrent request with the same key waits on the primary key until the first commits, then replays its response. If the first rolls back, the second goes ahead as a new request. See [0004](docs/engineering/0004-idempotent-logging.md).
- **Startup.** Migrations and the catalog sync each run under a Postgres advisory lock, so several instances can start together.

## Timeouts

Every wait on the database has a limit, so a slow or unreachable database fails a request quickly with `503` instead of holding it and its connection. See [0006](docs/engineering/0006-database-timeouts.md).

| Wait | Limit (default) | What happens |
| --- | --- | --- |
| A query running | 5 s, `DB_STATEMENT_TIMEOUT_MS` | PostgreSQL cancels it and releases its locks. |
| No answer at all (database frozen or cut off) | statement timeout + 1 s | The client gives up. PostgreSQL can't cancel a query when it can't run. |
| A free connection, or a new one opening | 3 s, `DB_CONNECTION_TIMEOUT_MS` | The request stops waiting. |
| A transaction left idle | 10 s, `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | PostgreSQL ends the session, so a stuck request can't hold locks. |

Each of these, and a database that is down, restarting or out of connections, is answered with `503 SERVICE_UNAVAILABLE` and `Retry-After: 5`. Other database errors stay `500`. With the compose stack, pausing PostgreSQL (`docker compose pause postgres`) gives `503` in about 6 s on open connections and 3 s on new ones. Stopping it gives `503` at once. Both recover on the next request once it is back.

Migrations use their own connection, with no timeout. `npm run seed` and `npm run bench` turn the statement timeout off unless `DB_STATEMENT_TIMEOUT_MS` is set, because seeding runs bulk inserts and `VACUUM`. With several instances, keep instances × `DB_POOL_MAX` under PostgreSQL's `max_connections` (100 by default).

## Performance

Measured on one client with 50,000 entries and 149,887 sets, timing the whole service call (every query of a request):

| Case | p50 (ms) | p95 (ms) |
| --- | ---: | ---: |
| History, page 1 | 1.45 | 2.43 |
| History, page 100 | 1.46 | 1.74 |
| History, `exercise=bench`, page 100 | 1.64 | 2.34 |
| History, `muscleGroup=chest`, page 100 | 1.70 | 2.03 |
| History, one month | 1.26 | 2.20 |
| Personal records, default comparison | 3.31 | 4.53 |

There is no sequential scan on workout tables, page depth adds no cost, and record queries are index-only scans. Setup, every case and the `EXPLAIN (ANALYZE, BUFFERS)` plans are in [docs/performance.md](docs/performance.md). Reproduce with:

```bash
docker compose up -d
DATABASE_URL=postgres://workouts:workouts@localhost:5432/workouts npm run seed -- --user=bench-user --entries=50000
DATABASE_URL=postgres://workouts:workouts@localhost:5432/workouts npm run bench -- --user=bench-user
```

### Load testing

A [k6](https://k6.io) load test in [`load-tests/`](load-tests/workouts.js) drives the running service over HTTP. Three scenarios run at once: coaches browsing history and records (70%), clients logging sessions (25%), and clients retrying a log with the same `Idempotency-Key` (5%). Every response is checked: status, the `data` envelope, cursor pagination, byte-identical replays and the `409` on a reused key. The test creates its own load-test clients. If `bench-user` is seeded, it sends half the reads to that client.

```bash
docker compose up -d
npm run load:test                          # smoke: about 1 VU per scenario for 30 s, every check must pass
npm run load:test -- -e PROFILE=load       # 40 iterations/s for 3 minutes, with latency thresholds
npm run load:test -- -e PROFILE=stress     # ramps to 320 iterations/s to find the ceiling; reports only
```

| Profile | Fails the run when |
| --- | --- |
| `smoke` | any check fails or any request fails |
| `load` | checks < 99%, errors ≥ 1%, read p95 ≥ 200 ms or write p95 ≥ 300 ms |
| `stress` | never; it reports latency, errors and dropped iterations |

Under `load` against the compose stack, with `bench-user` seeded, every check passed and no request failed out of 21,598. Read p95 was 5.83 ms and write p95 was 10.46 ms. The setup, the traffic mix and per-route results are in [docs/performance.md](docs/performance.md#load-test-over-http). Running it needs `k6` installed locally (`brew install k6`). The summary is also written to `load-tests/results/summary.json`.

## Design decisions and trade-offs

Larger decisions have their own records in [docs/engineering/](docs/engineering/README.md). The full design is in the [design spec](docs/superpowers/specs/2026-12-17-workout-logging-api-design.md).

- **Records are computed on read**, not stored. Each one is a `LIMIT 1` query on the covering index, a few milliseconds at 50k entries. Nothing has to be kept in sync on write, and any date range works.
- **Epley applies to 1-rep sets too**, so a single at 100 kg has an estimated 1RM of 103.33 kg. One formula for every set keeps estimates comparable. The catch is that a heavy single reads slightly above what was lifted.
- **Bodyweight sets count as weight 0.** An exercise only ever logged at 0 has records of 0 for every metric, not `null`: the sets exist, they just carry no external load.
- **The default comparison is this month to date vs all of last month**, both in the client's timezone. Early in a month the current period is short. Pass `from`/`to` and `compareFrom`/`compareTo` to compare equal ranges.
- **A curated `/exercises` list with shared rows.** Clients can log any exercise name. It becomes a shared row with no muscle groups, works in that client's history and records, but stays out of `GET /exercises`, which lists only the config file's exercises.
- **Idempotency keys instead of duplicate detection** ([0004](docs/engineering/0004-idempotent-logging.md)). Two identical sets logged minutes apart can be real, so the server can't tell a retry from a second set. The client can, with a key. The stored body is `json`, not `jsonb`, so a replay is byte-identical to the first response.
- **Cursors are bound to their filters.** A cursor carries a short hash of `exercise`, `muscleGroup`, `from` and `to`. Reusing it with other filters is a `400` instead of a silently wrong page.
- **An unknown exercise in a records query is `200` with `null` records**, not `404`. "No data yet" is a normal state for a client, not an error.
- **Drizzle ORM** over Prisma or TypeORM: typed SQL that stays close to Postgres, with good support for `numeric`, generated columns, covering indexes and hand-written queries like the keyset page.
- **NestJS 12 with our own `ZodValidationPipe`.** `nestjs-zod` supports only NestJS 10–11, and the pipe is small: it validates params, query and body and turns Zod issues into the error `details`. NestJS 12 is ESM-only, so the project is ESM, tested with Vitest and linted with oxlint.
- **Clients and entries can't be deleted** through the API. Removal is an operational task for now.

## What would change at scale

- **Stored all-time records.** The three all-time queries read every set of the exercise for the client (about 2 ms each at ~10,000 sets). For much longer histories, keep a `personal_records` row per client, exercise and metric, updated in the logging transaction. Period records stay computed on read.
- **Purge idempotency keys.** Keys are kept for now. A scheduled job would delete keys older than 24 hours, the usual retry window.
- **A connection pooler.** Each instance keeps up to `DB_POOL_MAX` connections. With many instances, PgBouncer in transaction mode in front of PostgreSQL would keep the total under `max_connections`, while each instance keeps its own timeouts.
- **Read replicas.** History and records are read-heavy and tolerate a little lag. Route them to replicas, and keep logging and the replay check on the primary.
- **Partition `workout_sets` by a hash of `user_id`.** Every query is per client, so each query touches one partition, and indexes and vacuum stay small.
- **A catalog admin API.** The exercise list changes through a config file and a restart. An admin endpoint (with the same validation and sync) would let coaches curate it live.
- **Cache records.** Cache the records response per client and exercise, invalidated when that client logs the exercise.

## Testing

```bash
npm test            # unit tests, no database
npm run test:e2e    # integration tests against a real PostgreSQL 17 (Testcontainers, needs Docker)
npm run lint        # oxlint, type-aware
npm run build
npm run load:test   # k6 smoke test against the running service (needs k6; see Load testing)
```

### CI/CD

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every pull request to `main`, on every push to `main`, and on demand. Every job must pass. See [decision 0005](docs/engineering/0005-ci-cd.md).

| Job | What it runs |
| --- | --- |
| `checks` | `format:check`, `lint`, `build`, a typecheck of `scripts/`, and unit tests with coverage (uploaded as an artifact) |
| `e2e` | every integration test, against a real PostgreSQL 17 (Testcontainers on the runner's Docker) |
| `smoke` | builds the image, starts it with PostgreSQL through `docker compose`, waits for `/health`, reads `demo-client`, then runs the k6 smoke profile |
| `publish` | only on a push to `main`, after the three jobs above pass: pushes the image to `ghcr.io/sangnguyen2810/workout-logging` as `sha-<short sha>` and `latest` |

- **Unit tests** cover the pure parts with fakes and a fixed `Clock`:
  - unit conversion, round trips and rounding;
  - Epley, volume and record tie-breaking;
  - name normalization;
  - cursors, including rejection under other filters;
  - idempotency body hashing;
  - instant → local day in several timezones;
  - this month vs last month, including January and month-length edges;
  - every validation rule, with its exact message;
  - the error shape, every body parser error, and Postgres invalid-text errors answered as `400`;
  - database settings and their limits, and which database errors count as unavailable, including real errors from the `pg` driver (refused, dropped and timed-out connections).
- **Integration tests** start the real app against a fresh Postgres container and call each endpoint over HTTP:
  - client create, read and update, `404` and `409`;
  - unknown clients on every route;
  - day boundaries by timezone, and history after a timezone change;
  - all-or-nothing bulk logging and mixed units;
  - partial and alias-aware search, and muscle group filters;
  - cursor walks with no duplicates or gaps;
  - empty results, and the record comparison;
  - concurrent logging that creates the same exercises;
  - idempotent replays: byte-identical body, `409` on a different body, concurrent requests with one key, per-client scope;
  - catalog sync, the `data` envelope and the error shape;
  - NUL in every text input answered as `400`, unsupported charsets and encodings as `415`;
  - `/health` returning `200`, and `503` when the database is unreachable;
  - timeouts on the real database: the session settings on every connection, a query stuck on a lock past the statement timeout, and a used-up pool, each answered `503` with `Retry-After`, then recovering. A log that times out saves nothing.
