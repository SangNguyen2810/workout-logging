# Workout Logging API Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A NestJS 12 + PostgreSQL service for logging workouts, browsing history and computing personal records, runnable with `docker compose up`.

**Architecture:** Feature modules (`users`, `exercises`, `workouts`, `personal-records`) over a Drizzle data layer. Pure domain code (units, PR math, dates and timezones, cursors, name normalization) has no framework dependencies and is unit-tested in isolation. Endpoints are covered by integration tests against a real Postgres in Testcontainers.

**Tech Stack:** Node 22, NestJS 12 (Express), TypeScript strict, PostgreSQL 17, Drizzle ORM + drizzle-kit + `pg`, Zod 4, nestjs-pino, @nestjs/config, @nestjs/terminus, Vitest + Supertest + @testcontainers/postgresql, oxlint. The project is ESM (NestJS 12 packages are ESM only): relative imports end in `.js`, and `import.meta.dirname` replaces `__dirname`.

**Spec:** `docs/superpowers/specs/2026-12-17-workout-logging-api-design.md`. Date and time decisions: `docs/engineering/0001-date-time-storage.md`, `docs/engineering/0002-performed-at.md`. Muscle group storage: `docs/engineering/0003-muscle-groups.md`. Idempotent logging: `docs/engineering/0004-idempotent-logging.md`.

## Global Constraints

- NestJS 12 only; no `nestjs-zod` (it requires Nest ≤ 11). Validation goes through our own `ZodValidationPipe`.
- TypeScript `strict: true`. No `any` in `src/`.
- Every stored time is a Postgres `timestamptz`. There is no `DATE` column. Instants on the wire are strict UTC ISO 8601 strings ending in `Z`; offsets are rejected.
- Local days (`date` in responses; `from`/`to`/`compareFrom`/`compareTo` filters) are `YYYY-MM-DD` strings in the user's timezone, computed on read. Day arithmetic parses them as UTC midnight (`Date.UTC(y, m - 1, d)`), so the server's own timezone never matters. Never build a JS `Date` from user input in local time.
- Day ranges become UTC bounds in SQL: `performed_at >= ($from::timestamp AT TIME ZONE $tz) AND performed_at < (($to::date + 1)::timestamp AT TIME ZONE $tz)`. No JS timezone library.
- "Now" and "today" come only from the injected `Clock`: `now()` and `today(timeZone)`. There is no server timezone setting.
- Every workout and PR route loads the user first (`404 NOT_FOUND` if missing) and uses `user.timezone`.
- Units are defined only in `src/units/units.registry.ts`. No other file may name `kg` or `lb` in logic (tests and the catalog config excepted). Defaults use `BASE_UNIT` from the registry.
- Muscle groups come only from `config/exercises.json` via the catalog, stored in `muscle_groups` and `exercise_muscle_groups`; no muscle group codes or exercise names in business logic.
- API weights are rounded to 2 decimals; stored values are never rounded. If the requested unit equals the stored unit, return the stored `weight` unchanged.
- Ids are numbers internally (Drizzle `bigint({ mode: 'number' })`) and strings in JSON.
- Every error response has the shape `{ statusCode, error, message, details, requestId }`.
- Every success response puts its payload under `data`, with `message` beside it where the spec has one.
- Unit tests: `src/**/*.spec.ts`, run by `npm test`. Integration tests: `test/**/*.e2e-spec.ts`, run by `npm run test:e2e` (requires Docker).
- Commits: the subject is `[Type] Short summary` (e.g. `[Feat] Add unit registry`); no attribution trailers. Ask the user before every commit.
- Repo text reads as a real product: no references to tests of the author, interviews or assignments.
- `AI_WORKFLOW.md` notes: when AI output in a task was wrong or suboptimal, or a suggestion was rejected, add a dated bullet under `## Notes` with what happened and the fix. Only real events.

## Review Focus

1. **Unit round-trip:** a set logged as 185 lb, read back with `unit=lb`, must be exactly 185, and 83.91 with `unit=kg`. Test in Task 10.
2. **Pages with many entries at one moment:** 45 entries with the same `performedAt`, read in pages of 20, must return all 45 exactly once (the `id` tie-breaker in the keyset). Test in Task 11.
3. **Search text with SQL wildcards:** `exercise=%` or `exercise=_` must match literally, not everything. Test in Task 11.
4. **Year boundary in comparisons:** with today = 2027-01-15, the default `previous` is 2026-12-01 → 2026-12-31; with today = 2026-03-31, `previous` is 2026-02-01 → 2026-02-28. Test in Task 5.
5. **Mixed units in PRs:** 100 lb (45.36 kg) must not beat 60 kg for max weight, because comparison is on `weight_kg`. Test in Task 12.
6. **Day boundary by timezone:** a workout at `2026-11-30T18:00:00Z` belongs to 2026-12-01 for an `Asia/Ho_Chi_Minh` user (so it's in December's PRs and a `from=2026-12-01` history filter) but to 2026-11-30 for a `Europe/London` user. Tests in Tasks 10, 11 and 12.
7. **Timezone change:** after `PATCH /users/:userId` changes the timezone, history and PRs report days in the new timezone with no data change. Test in Task 11.
8. **Muscle group filter right after startup:** the first `muscleGroup=chest` request after boot returns `200`, so filters never validate against a list captured before the catalog synced. Tests in Tasks 7 and 11.
9. **Retries:** the same request sent twice with one `Idempotency-Key`, including concurrently, saves once and returns the same body. Test in Task 10.

---

## File structure

```
src/
  main.ts                         bootstrap: filter, body limit, shutdown hooks, logger
  app.module.ts
  config/env.schema.ts            Zod env schema + validate()
  common/
    api-messages.ts               ERROR_CODES and MESSAGES: every error code and client-facing message
    fields.ts                     shared field schemas: textField, unitField, isoDateField, type messages
    clock.ts                      Clock interface (now, today(tz)), CLOCK token, SystemClock
    dates.ts                      local-day helpers, timezone validation, instant → local day
    errors.ts                     AppError, ValidationError, NotFoundError, ConflictError
    zod-validation.pipe.ts
    all-exceptions.filter.ts
    cursor.ts                     encodeCursor / decodeCursor
  database/
    schema.ts                     Drizzle tables
    database.module.ts            DB provider (DRIZZLE token), pool config and timeouts, pool lifecycle
    pg-errors.ts                  SQLSTATE helpers, isDatabaseUnavailable
    migrate.ts                    runs drizzle migrations (used by Docker entrypoint and tests)
  users/
    users.schemas.ts              Zod: create body, update body, userId param
    users.repository.ts
    users.service.ts              create, get, update, requireUser
    users.controller.ts
    users.module.ts
  units/
    units.registry.ts
    unit-converter.ts
    units.module.ts
  exercises/
    normalize-name.ts
    catalog-file.ts               reads + validates config/exercises.json
    exercises.repository.ts
    exercise-catalog.service.ts
    exercises.controller.ts       GET /exercises, GET /muscle-groups
    exercises.module.ts
  workouts/
    workouts.schemas.ts           Zod: log body, history query, userId param
    workouts.repository.ts
    workouts.service.ts
    workouts.controller.ts
    workouts.module.ts
  personal-records/
    pr-math.ts                    volume, estimated1RM
    periods.ts                    resolvePeriods
    personal-records.schemas.ts
    personal-records.repository.ts
    personal-records.service.ts
    personal-records.controller.ts
    personal-records.module.ts
  health/health.controller.ts, health.module.ts
config/exercises.json
drizzle/                          generated migrations
scripts/seed.ts, scripts/bench.ts
test/support/                     global-setup.ts, app.ts, db.ts
test/*.e2e-spec.ts
Dockerfile, docker-compose.yml, .env.example, README.md, AI_WORKFLOW.md
```

---

## Phase 1 — Foundation

### Task 1: Project scaffold, config, logging, health

**Files:**
- Create: `package.json`, `tsconfig.json`, `tsconfig.build.json`, `nest-cli.json`, `vitest.config.ts`, `vitest.config.e2e.ts`, `.gitignore`, `.env.example`, `.prettierrc`, `.oxlintrc.json`
- Create: `src/main.ts`, `src/app.module.ts`, `src/config/env.schema.ts`, `src/health/health.controller.ts`, `src/health/health.module.ts`
- Test: `src/config/env.schema.spec.ts`

**Interfaces:**
- Produces: `envSchema` (Zod) and `type Env = z.infer<typeof envSchema>` with `DATABASE_URL: string`, `PORT: number` (default 3000), `LOG_LEVEL` (`fatal|error|warn|info|debug|trace`, default `info`), `EXERCISE_CATALOG_PATH` (default `config/exercises.json`). `validateEnv(raw: Record<string, unknown>): Env` throws with every invalid key listed.
- Produces: `ConfigService<Env, true>` available globally.

- [x] **Step 1:** Scaffold with `npx @nestjs/cli@12 new <scratch dir> --package-manager npm --skip-git --strict --skip-install` and copy its config into the repo (the repo already has files). Remove the sample controller/service/spec, the generated `AGENTS.md`/`CLAUDE.md`, and the hosted telemetry (`@nestjs/observe`) and deploy (`@nestjs/mau`) packages it wires in. Add `"engines": { "node": ">=22" }`. Merge `.gitignore`: keep the existing `*.pdf` line and add `node_modules`, `dist`, `.env` and `coverage`.
- [x] **Step 2:** Install `zod @nestjs/config nestjs-pino pino-http @nestjs/terminus`, dev `pino-pretty`.
- [x] **Step 3: Write the failing test** `src/config/env.schema.spec.ts`:

```ts
it('applies defaults', () => {
  const env = validateEnv({ DATABASE_URL: 'postgres://u:p@localhost:5432/db' });
  expect(env.PORT).toBe(3000);
  expect(env.LOG_LEVEL).toBe('info');
  expect(env.EXERCISE_CATALOG_PATH).toBe('config/exercises.json');
});
it('lists every invalid key', () => {
  expect(() => validateEnv({ PORT: 'abc' })).toThrow(/DATABASE_URL[\s\S]*PORT|PORT[\s\S]*DATABASE_URL/);
});
```

- [x] **Step 4:** Run `npm test -- env.schema` → FAIL (module not found).
- [x] **Step 5:** Implement `src/config/env.schema.ts`.
- [x] **Step 6:** Run `npm test -- env.schema` → PASS.
- [x] **Step 7:** Wire `ConfigModule.forRoot({ isGlobal: true, validate: validateEnv })` and `LoggerModule.forRootAsync` (nestjs-pino: level from config; `genReqId` uses the `x-request-id` header or `randomUUID()` and echoes it in the response header; `pino-pretty` transport only when `NODE_ENV !== 'production'`; redact `req.headers.authorization`). In `main.ts`: `bufferLogs: true`, `app.useLogger(app.get(Logger))`, `enableShutdownHooks()`, JSON body limit `1mb`. Add `GET /health` with `HealthCheckService` (database check is added in Task 2).
- [x] **Step 8:** `AI_WORKFLOW.md` already exists at the repo root. Don't recreate it; add dated bullets under its `## Notes` as tasks go.
- [x] **Step 9:** Verify `npm run build && npm run lint && npm test` all pass; `DATABASE_URL=postgres://x npm run start` logs JSON-capable output and `curl localhost:3000/health` returns `200`.
- [ ] **Step 10:** Ask, then commit: `[Feat] Scaffold NestJS service with config, logging and health check`.

### Task 2: Database schema, migrations, test database

**Files:**
- Create: `docker-compose.yml` (postgres service only for now), `drizzle.config.ts`, `src/database/schema.ts`, `src/database/database.module.ts`, `src/database/migrate.ts`, `drizzle/*` (generated)
- Create: `test/support/global-setup.ts` (returns its own teardown), `test/support/db.ts`
- Modify: `src/health/health.controller.ts` (add DB ping), `vitest.config.e2e.ts`
- Test: `test/schema.e2e-spec.ts`

**Interfaces:**
- Produces tables per spec §6.2: `users`, `exercises`, `muscleGroups`, `exerciseMuscleGroups`, `workoutEntries`, `workoutSets`, `idempotencyKeys` (Drizzle exports). `exercises` has no muscle group column and has `inCatalog` (`boolean NOT NULL DEFAULT false`). Every time column is `timestamp({ withTimezone: true, mode: 'date' })`; `users.timezone` defaults to `'Asia/Ho_Chi_Minh'`; `workout_entries.user_id` references `users.id`. `weight`, `weightKg`, `volumeKg`, `e1rmKg` are `numeric({ mode: 'number' })`; `volumeKg` and `e1rmKg` are `.generatedAlwaysAs(sql\`…\`)` exactly as in the spec. The pg_trgm extension and the GIN trigram index on `exercises.normalized_name` go in a hand-written migration step if drizzle-kit can't express them. So does the PR index's `INCLUDE (weight_kg, volume_kg, e1rm_kg, reps, weight, unit, id)` clause.
- Produces: `DRIZZLE` injection token; `type Db = NodePgDatabase<typeof schema>`; `type Tx` (the transaction type of `Db`).
- Produces: `runMigrations(databaseUrl: string): Promise<void>` in `src/database/migrate.ts`. It opens one `pg.Client`, takes `pg_advisory_lock(<fixed migrations key>)`, runs the Drizzle migrator on that client, then unlocks and closes, so instances starting together migrate one at a time. Also runnable as `node dist/database/migrate.js`.
- Produces (test support): Vitest `globalSetup` starts one `PostgreSqlContainer('postgres:17-alpine')`, runs `runMigrations`, and hands the URL to test files with `provide('databaseUrl', …)` (read with `inject`); `resetDb(db: Db): Promise<void>` runs `TRUNCATE idempotency_keys, workout_sets, workout_entries, exercise_muscle_groups, muscle_groups, exercises, users RESTART IDENTITY CASCADE` (e2e suites with a running app call `catalog.sync()` afterwards to restore the catalog); `insertUser(db, id, timezone?)` creates a test user; `pgErrorCode(promise)` returns the SQLSTATE of a failed query (Drizzle wraps driver errors in `cause`), so constraint tests assert on `23505`/`23503`/`23514` rather than message text. E2e files run one at a time (`fileParallelism: false`) because they share one database.

- [x] **Step 1:** Install `drizzle-orm pg`, dev `drizzle-kit @types/pg @testcontainers/postgresql supertest @types/supertest`.
- [x] **Step 2: Write the failing test** `test/schema.e2e-spec.ts`:

```ts
it('computes volume and estimated 1RM in the database', async () => {
  // insert exercise, entry, and a set with weight_kg = 100, reps = 10
  const [row] = await db.select().from(workoutSets);
  expect(row.volumeKg).toBe(1000);
  expect(row.e1rmKg).toBeCloseTo(133.3333, 4);
});
it('rejects zero reps and negative weight', async () => {
  await expect(insertSet({ reps: 0 })).rejects.toThrow(/check/i);
  await expect(insertSet({ weight: -1 })).rejects.toThrow(/check/i);
});
it('allows only one exercise per normalized name', async () => {
  await insertExercise('bench press');
  await expect(insertExercise('bench press')).rejects.toThrow(/unique/i);
});
it('rejects a link to a muscle group that does not exist', async () => {
  const ex = await insertExercise('bench press');
  await expect(db.insert(exerciseMuscleGroups).values({ exerciseId: ex.id, muscleGroupId: 999 })).rejects.toThrow(/foreign key/i);
});
it('defaults a new user to the Ho Chi Minh timezone', async () => {
  await db.insert(users).values({ id: 'u1' });
  const [u] = await db.select().from(users);
  expect(u.timezone).toBe('Asia/Ho_Chi_Minh');
});
it('rejects an entry for a user that does not exist', async () => {
  await expect(insertEntry({ userId: 'ghost' })).rejects.toThrow(/foreign key/i);
});
```

- [x] **Step 3:** Run `npm run test:e2e -- schema` → FAIL (tables missing).
- [x] **Step 4:** Write `schema.ts` with every column, constraint and index from spec §6.2; run `npx drizzle-kit generate`; add the pg_trgm extension and trigram index to the migration; implement `runMigrations` and `DatabaseModule` (a `pg.Pool` from `DATABASE_URL`, closed in `onApplicationShutdown`).
- [x] **Step 5:** Run `npm run test:e2e -- schema` → PASS.
- [x] **Step 6:** Add a `postgres:17-alpine` service with a `pg_isready` healthcheck and a named volume to `docker-compose.yml`. Add the DB ping to `/health`.
- [x] **Step 7:** Verify `docker compose up -d postgres && npm run build && node dist/database/migrate.js` succeeds; `\d workout_sets` in psql shows the generated columns, `performed_at timestamptz` and both indexes, the PR index with its `INCLUDE` columns.
- [ ] **Step 8:** Ask, then commit: `[Feat] Add PostgreSQL schema, migrations and test database`.

## Phase 2 — Domain core (no framework, no database)

### Task 3: Unit registry and converter

**Files:**
- Create: `src/units/units.registry.ts`, `src/units/unit-converter.ts`, `src/units/units.module.ts`
- Test: `src/units/unit-converter.spec.ts`

**Interfaces:**
- Produces: `UNITS = { kg: { toKg: 1 }, lb: { toKg: 0.45359237 } } as const`; `type Unit = keyof typeof UNITS`; `UNIT_CODES: [Unit, ...Unit[]]` (for `z.enum`); `BASE_UNIT: Unit = 'kg'`, the storage unit and default (a test asserts `UNITS[BASE_UNIT].toKg === 1`).
- Produces: `class UnitConverter` (injectable, exported by `UnitsModule`) with `toKg(weight: number, unit: Unit): number`, `fromKg(weightKg: number, unit: Unit): number`, and `present(stored: { weight: number; unit: Unit; weightKg: number }, target: Unit | undefined): { weight: number; unit: Unit }` (returns the stored weight unchanged when `target` is undefined or equals `stored.unit`, otherwise `round2(fromKg(weightKg, target))`). Also `round2(n: number): number`, rounding half away from zero for negative values too (PR `change` can be negative) and never returning `-0`.

- [x] **Step 1: Write the failing tests:**

```ts
expect(c.toKg(100, 'lb')).toBeCloseTo(45.359237, 6);
expect(c.fromKg(45.359237, 'lb')).toBeCloseTo(100, 6);
expect(c.present({ weight: 185, unit: 'lb', weightKg: c.toKg(185, 'lb') }, 'lb')).toEqual({ weight: 185, unit: 'lb' });
expect(c.present({ weight: 185, unit: 'lb', weightKg: c.toKg(185, 'lb') }, 'kg')).toEqual({ weight: 83.91, unit: 'kg' });
expect(c.present({ weight: 100, unit: 'kg', weightKg: 100 }, undefined)).toEqual({ weight: 100, unit: 'kg' });
expect(round2(0.125)).toBe(0.13);
it('every registered unit round-trips', () => {
  for (const u of UNIT_CODES) expect(c.fromKg(c.toKg(72.5, u), u)).toBeCloseTo(72.5, 9);
});
```

- [x] **Step 2:** Run `npm test -- unit-converter` → FAIL.
- [x] **Step 3:** Implement. `round2` must round half away from zero correctly for values like 0.125 (use `Math.round((n + Number.EPSILON) * 100) / 100`).
- [x] **Step 4:** Run → PASS.
- [ ] **Step 5:** Ask, then commit: `[Feat] Add unit registry and converter`.

### Task 4: PR math and exercise name normalization

**Files:**
- Create: `src/personal-records/pr-math.ts`, `src/exercises/normalize-name.ts`
- Test: `src/personal-records/pr-math.spec.ts`, `src/exercises/normalize-name.spec.ts`

**Interfaces:**
- Produces: `volume(reps: number, weightKg: number): number`; `estimated1RM(reps: number, weightKg: number): number` (Epley, `weightKg * (1 + reps / 30)`, applied for every rep count). These mirror the DB's generated columns and are the reference in tests.
- Produces: `normalizeExerciseName(name: string): string` (NFKC, trim, collapse internal whitespace to one space, lowercase).

- [x] **Step 1: Write the failing tests:**

```ts
expect(volume(10, 100)).toBe(1000);
expect(estimated1RM(10, 100)).toBeCloseTo(133.3333, 4);
expect(estimated1RM(1, 100)).toBeCloseTo(103.3333, 4);
expect(estimated1RM(5, 0)).toBe(0);
expect(normalizeExerciseName('  Bench   Press ')).toBe('bench press');
expect(normalizeExerciseName('BENCH\tPRESS')).toBe('bench press');
expect(normalizeExerciseName('Ｂench Press')).toBe('bench press'); // full-width B
```

- [x] **Step 2:** Run `npm test -- pr-math normalize-name` → FAIL.
- [x] **Step 3:** Implement both files.
- [x] **Step 4:** Run → PASS.
- [ ] **Step 5:** Ask, then commit: `[Feat] Add PR formulas and exercise name normalization`.

### Task 5: Dates, timezones, clock and comparison periods

**Files:**
- Create: `src/common/dates.ts`, `src/common/clock.ts`, `src/personal-records/periods.ts`
- Test: `src/common/dates.spec.ts`, `src/common/clock.spec.ts`, `src/personal-records/periods.spec.ts`

**Interfaces:**
- Produces (`dates.ts`): `type IsoDate = string`; `isValidIsoDate(s: string): boolean` (rejects `2026-02-30`, `2026-2-3`, `2026-13-01`); `addDays(d: IsoDate, n: number): IsoDate`; `startOfMonth(d)`, `endOfMonth(d)`, `startOfPreviousMonth(d)`, `endOfPreviousMonth(d)`: all `IsoDate`; `isValidTimeZone(tz: string): boolean` (must start with a letter, then `try { new Intl.DateTimeFormat('en-US', { timeZone: tz }) } catch`; raw offsets like `+07:00` are rejected because `Intl` accepts them but Postgres `AT TIME ZONE` reads them with the POSIX sign, as UTC-7); `localDate(instant: Date, timeZone: string): IsoDate` using `Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })`; `UTC_INSTANT_RE = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,3})?Z$/` (real clock values only: `Date.parse` would accept `T24:00:00Z` as the next midnight) and `parseUtcInstant(s: string): Date | null` (null unless it matches the regex, the date part passes `isValidIsoDate`, and `Date.parse` succeeds).
- Produces (`clock.ts`): `interface Clock { now(): Date; today(timeZone: string): IsoDate }`; `CLOCK` token; `class SystemClock implements Clock` (`today` = `localDate(this.now(), timeZone)`). Provided by a global `ClockModule` imported in `AppModule`. Tests override it with a fixed clock.
- Produces (`periods.ts`): `type DateRange = { from: IsoDate; to: IsoDate }`; `resolvePeriods(q: { from?: IsoDate; to?: IsoDate; compareFrom?: IsoDate; compareTo?: IsoDate }, today: IsoDate): { current: DateRange; previous: DateRange | null }`. Rules per spec §6.5: with no dates, current = start of this month → today and previous = all of last month; with `from`/`to` only, previous = null; with all four, both as given. Pair and range-order validation lives in the Zod schema (Task 12), not here.

- [x] **Step 1: Write the failing tests:**

```ts
// periods.spec.ts
expect(resolvePeriods({}, '2026-12-17')).toEqual({
  current: { from: '2026-12-01', to: '2026-12-17' }, previous: { from: '2026-11-01', to: '2026-11-30' } });
expect(resolvePeriods({}, '2027-01-15').previous).toEqual({ from: '2026-12-01', to: '2026-12-31' });
expect(resolvePeriods({}, '2026-03-31').previous).toEqual({ from: '2026-02-01', to: '2026-02-28' });
expect(resolvePeriods({}, '2028-03-01').previous).toEqual({ from: '2028-02-01', to: '2028-02-29' });
expect(resolvePeriods({ from: '2026-01-01', to: '2026-06-30' }, '2026-12-17').previous).toBeNull();
// dates.spec.ts
expect(isValidIsoDate('2026-02-30')).toBe(false);
expect(isValidIsoDate('2028-02-29')).toBe(true);
expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
expect(localDate(new Date('2026-11-30T18:00:00Z'), 'Asia/Ho_Chi_Minh')).toBe('2026-12-01');
expect(localDate(new Date('2026-11-30T18:00:00Z'), 'Europe/London')).toBe('2026-11-30');
expect(isValidTimeZone('Asia/Ho_Chi_Minh')).toBe(true);
expect(isValidTimeZone('Mars/Base')).toBe(false);
expect(parseUtcInstant('2026-12-16T23:00:00Z')?.toISOString()).toBe('2026-12-16T23:00:00.000Z');
expect(parseUtcInstant('2026-12-16T23:00:00.123Z')).not.toBeNull();
for (const bad of ['2026-12-17T06:00:00+07:00', '2026-12-16 23:00:00Z', '2026-12-16T23:00:00', '2026-02-30T10:00:00Z', '2026-12-16'])
  expect(parseUtcInstant(bad)).toBeNull();
// clock.spec.ts (fake timers at 2026-12-17T23:30:00Z)
expect(new SystemClock().today('UTC')).toBe('2026-12-17');
expect(new SystemClock().today('Asia/Ho_Chi_Minh')).toBe('2026-12-18');
```

- [x] **Step 2:** Run `npm test -- dates clock periods` → FAIL.
- [x] **Step 3:** Implement. Day math parses `YYYY-MM-DD` into UTC `Date.UTC(y, m - 1, d)` and formats back with `toISOString().slice(0, 10)`.
- [x] **Step 4:** Run → PASS.
- [ ] **Step 5:** Ask, then commit: `[Feat] Add date and timezone helpers, clock and comparison periods`.

### Task 6: Errors, validation pipe and exception filter

**Files:**
- Create: `src/common/errors.ts`, `src/common/zod-validation.pipe.ts`, `src/common/all-exceptions.filter.ts`, `src/common/cursor.ts`
- Create: `src/common/request-id.ts` (request id middleware, registered in `main.ts` before the body parser and reused by the logger's `genReqId`)
- Modify: `src/app.module.ts` (register the filter with `APP_FILTER`, so it gets the transient-scoped `PinoLogger` injected and test apps get it too)
- Test: `src/common/zod-validation.pipe.spec.ts`, `src/common/all-exceptions.filter.spec.ts`, `src/common/cursor.spec.ts`

**Interfaces:**
- Produces: `class AppError extends Error { constructor(statusCode: number, code: string, message: string, details?: ErrorDetail[]) }`; `type ErrorDetail = { path: string; code: string; message: string }`; `class ValidationError extends AppError` (400, `VALIDATION_ERROR`, message `Request validation failed`); `class NotFoundError extends AppError` (404, `NOT_FOUND`, e.g. `User not found`); `class ConflictError extends AppError` (409, `CONFLICT`).
- Produces: `class ZodValidationPipe implements PipeTransform` constructed with a `ZodType`; returns parsed data; on failure throws `ValidationError` with one detail per Zod issue. `path` is formatted like `entries[2].sets[0].weight` (numeric segments as `[n]`).
- Produces: `AllExceptionsFilter` mapping: `AppError` → its own fields; Nest `HttpException` 404 → `NOT_FOUND`; Express body parser `entity.parse.failed` → 400 `VALIDATION_ERROR` "Malformed JSON body"; `entity.too.large` → 413 `PAYLOAD_TOO_LARGE` (Nest's Express adapter wraps these in an `HttpException` with the parser error as `cause`, so the filter checks `cause.type` too); the other body parser errors per Task 17; anything else → 500 `INTERNAL_ERROR` "Internal server error" (logs the error with stack at `error`). `requestId` comes from `req.id`. For every `VALIDATION_ERROR` (including malformed JSON) it logs one `warn` line: `{ event: 'validation_failed', requestId, userId: req.params.userId ?? null, method, route: req.route?.path ?? req.path, issues: details.map(({ path, code }) => ({ path, code })) }`. The body is never logged.
- Produces: `cursorFilterKey(f: { exercise?: string; muscleGroup?: string; from?: IsoDate; to?: IsoDate }): string` (the first 16 hex characters of SHA-256 over the filters as JSON with sorted keys, absent filters omitted); `encodeCursor(c: { performedAt: Date; id: number }, filterKey: string): string` (base64url JSON, instant as ISO `Z` string, key as `f`) and `decodeCursor(s: string, filterKey: string): { performedAt: Date; id: number }`, which throws `ValidationError` with path `cursor` for anything malformed (bad base64, bad JSON, an instant `parseUtcInstant` rejects, non-positive or non-integer id) and, with message `cursor does not match the current filters`, when `f` differs from `filterKey`.

- [x] **Step 1: Write the failing tests:**

```ts
// pipe
const pipe = new ZodValidationPipe(z.object({ entries: z.array(z.object({ sets: z.array(z.object({ weight: z.number().min(0) })) })) }));
try { pipe.transform({ entries: [{ sets: [{ weight: -1 }] }] }, meta); fail(); }
catch (e) { expect(e).toBeInstanceOf(ValidationError);
  expect((e as ValidationError).details[0]).toMatchObject({ path: 'entries[0].sets[0].weight', code: 'too_small' }); }
// filter (with a fake ArgumentsHost and logger spy)
expect(body).toEqual({ statusCode: 400, error: 'VALIDATION_ERROR', message: 'Request validation failed', details: [...], requestId: 'req-1' });
expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'validation_failed', userId: 'u1' }), expect.any(String));
expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('secret-body-value');
expect(filterOf(new Error('boom'))).toMatchObject({ statusCode: 500, error: 'INTERNAL_ERROR', message: 'Internal server error' });
// cursor
const at = new Date('2026-12-16T23:00:00.000Z');
const key = cursorFilterKey({ exercise: 'bench' });
expect(decodeCursor(encodeCursor({ performedAt: at, id: 42 }, key), key)).toEqual({ performedAt: at, id: 42 });
expect(() => decodeCursor(encodeCursor({ performedAt: at, id: 42 }, key), cursorFilterKey({}))).toThrow(ValidationError);
expect(cursorFilterKey({ exercise: 'bench', from: '2026-12-01' })).toBe(cursorFilterKey({ from: '2026-12-01', exercise: 'bench' }));
for (const bad of ['', 'not-base64!', encodeB64('{}'), encodeB64('{"performedAt":"2026-02-30T00:00:00Z","id":1}'), encodeB64('{"performedAt":"2026-12-16T23:00:00+07:00","id":1}'), encodeB64('{"performedAt":"2026-01-01T00:00:00Z","id":-1}')])
  expect(() => decodeCursor(bad, key)).toThrow(ValidationError);
```

- [x] **Step 2:** Run `npm test -- zod-validation all-exceptions cursor` → FAIL.
- [x] **Step 3:** Implement the four files; register `AllExceptionsFilter` with `APP_FILTER` (it gets `PinoLogger` injected).
- [x] **Step 4:** Run → PASS.
- [ ] **Step 5:** Ask, then commit: `[Feat] Add structured errors, Zod validation pipe and cursor codec`.

## Phase 3 — Features

### Task 7: Exercise catalog

**Files:**
- Create: `config/exercises.json` with a `muscleGroups` section (`{ code, name }` for `chest, back, shoulders, biceps, triceps, forearms, core, quads, hamstrings, glutes, calves, full_body`) and an `exercises` section (about 30 common exercises with aliases and group codes), `src/exercises/catalog-file.ts`, `src/exercises/exercises.repository.ts`, `src/exercises/exercise-catalog.service.ts`, `src/exercises/exercises.controller.ts`, `src/exercises/exercises.module.ts`, `src/exercises/muscle-group-filter.ts`, `src/exercises/exercises.schemas.ts`, `src/configure-app.ts`, `test/support/app.ts`, `test/support/env.ts`
- Test: `src/exercises/catalog-file.spec.ts`, `test/exercises.e2e-spec.ts`

**Interfaces:**
- Consumes: `normalizeExerciseName`, `Db`, `Tx`, `ZodValidationPipe`.
- Produces: `type ExerciseRow = { id: number; name: string; normalizedName: string; muscleGroups: string[] }`.
- Produces: `type MuscleGroup = { code: string; name: string }`; `type CatalogFile = { muscleGroups: MuscleGroup[]; exercises: CatalogEntry[] }`.
- Produces: `loadCatalogFile(path: string): CatalogFile`, which validates the file with Zod: group codes unique and matching `^[a-z][a-z_]{0,39}$`; every exercise's codes listed in `muscleGroups`, none listed twice; exercise names unique after normalizing; no alias equal to another exercise's name or alias. Throws with the file path and problem on failure; the app refuses to start.
- Produces: `CatalogSource { load(): CatalogFile }` behind the `CATALOG_SOURCE` token; the default reads `EXERCISE_CATALOG_PATH` with `loadCatalogFile`, and tests construct the service with another source (`catalogWith(file)`).
- Produces: `ExerciseCatalogService` with:
  - `onModuleInit()`: loads the file and calls `sync()`. Nest awaits it before initializing modules that import `ExercisesModule` and before the app listens, so the catalog is in the database and in memory before any request.
  - `sync(): Promise<void>`: one transaction that first takes `pg_advisory_xact_lock(<fixed catalog key>)`, then (1) upserts groups `ON CONFLICT (code) DO UPDATE SET name`, (2) sets `in_catalog = false` on every exercise, then upserts the file's exercises with `in_catalog = true` (`ON CONFLICT (normalized_name) DO UPDATE SET name, in_catalog = true`), (3) `DELETE FROM exercise_muscle_groups` and inserts the file's links in one multi-row insert, (4) deletes groups whose code isn't in the file. Then rebuilds the in-memory alias map `normalizedAlias → canonical normalizedName` and the group list.
  - `muscleGroups(): MuscleGroup[]`: the in-memory list, ordered by name. `muscleGroupCodes(): string[]` for validation.
  - `canonicalName(name: string): string`: normalizes and resolves aliases.
  - `resolveOrCreate(tx: Tx, names: string[]): Promise<Map<string, ExerciseRow>>`, keyed by canonical normalized name. Missing rows are inserted with `ON CONFLICT DO NOTHING`, then all are re-selected in one query. Unknown exercises get no muscle group links and `name` = the trimmed input. `ExerciseRow.muscleGroups` is read with `array_agg(mg.code ORDER BY mg.code)` over a left join (empty array when there are none).
  - `findByName(name: string): Promise<ExerciseRow | null>`.
  - `findIds(filter: { search?: string; muscleGroup?: string }): Promise<number[] | null>`: `null` when no filter is given (no restriction); otherwise matching ids (possibly empty). `search` is first normalized with `normalizeExerciseName`, then matches `normalized_name ILIKE '%' || escaped || '%' ESCAPE '\'` (with `%`, `_` and `\` escaped) or any canonical exercise whose alias contains it (aliases are matched in memory and passed as `normalized_name = ANY($canonicals)`). `muscleGroup` selects `exercise_id` from `exercise_muscle_groups` joined to `muscle_groups` on `code`. Both together must both match.
- Produces: `buildMuscleGroupFilter(getCodes: () => readonly string[])`, a Zod schema for an optional `muscleGroup` that must be one of the codes `getCodes()` returns **when the request is validated** (message `muscleGroup must be one of: <codes, comma-separated>`). Schemas that take `muscleGroup` are built once with `() => catalog.muscleGroupCodes()`, so they never hold a list captured before the catalog synced, and they follow a re-sync.
- Produces: `GET /exercises?search=&muscleGroup=` → `{ data: [{ id, name, muscleGroups }], message }`, only exercises with `in_catalog = true`, ordered by name; `message` is `"No exercises found"` when empty; unknown `muscleGroup` → `400`.
- Produces: `GET /muscle-groups` → `{ data: MuscleGroup[] }`, ordered by name.

- [x] **Step 1: Write failing unit tests** for `loadCatalogFile`: a valid file parses; a duplicate name after normalizing (`"Squat"` and `" squat"`) throws mentioning the path; an alias colliding with another exercise throws; a duplicate group code throws; a code like `Quads` or `quads!` throws; an exercise naming a code not in `muscleGroups` (`"quad"`) throws naming the exercise and code.
- [x] **Step 2: Write failing integration tests** `test/exercises.e2e-spec.ts`. A `beforeEach` runs `resetDb(db)` then `catalog.sync()` with the default file, so a test that syncs a different file doesn't leak into later ones:

```ts
it('syncs the catalog at startup', async () => {
  const res = await request(app).get('/exercises?muscleGroup=chest').expect(200);
  expect(res.body.data.map((e) => e.name)).toContain('Bench Press');
});
it('lists only catalog exercises, not ones clients typed in', async () => {
  await db.transaction((tx) => catalog.resolveOrCreate(tx, ['My Secret Lift']));
  const res = await request(app).get('/exercises?search=secret').expect(200);
  expect(res.body.data).toEqual([]);
});
it('treats % and _ in search as literal characters', async () => {
  const res = await request(app).get('/exercises?search=%25').expect(200);
  expect(res.body.data).toEqual([]);
  expect(res.body.message).toBe('No exercises found');
});
it('creates one row when two transactions add the same new exercise at once', async () => {
  await Promise.all([1, 2, 3, 4, 5].map(() => db.transaction((tx) => catalog.resolveOrCreate(tx, ['Zercher Squat']))));
  const rows = await db.select().from(exercises).where(eq(exercises.normalizedName, 'zercher squat'));
  expect(rows).toHaveLength(1);
});
it('resolves aliases to the canonical exercise', async () => {
  expect((await catalog.findByName('barbell bench press'))?.name).toBe('Bench Press');
});
it('rejects an unknown muscle group filter with the valid list', async () => {
  const res = await request(app).get('/exercises?muscleGroup=chst').expect(400);
  expect(res.body.details[0]).toMatchObject({ path: 'muscleGroup' });
  expect(res.body.details[0].message).toMatch(/^muscleGroup must be one of: .*chest/);
});
it('lists muscle groups with display names', async () => {
  const res = await request(app).get('/muscle-groups').expect(200);
  expect(res.body.data).toContainEqual({ code: 'quads', name: 'Quadriceps' });
});
it('replaces links and removes groups dropped from the file on re-sync', async () => {
  // re-run sync with a test catalog where Bench Press lists only "chest" and "triceps" is gone
  await catalogWith(testCatalog).sync();
  expect((await catalog.findByName('bench press'))?.muscleGroups).toEqual(['chest']);
  expect(await countWhere(muscleGroups, eq(muscleGroups.code, 'triceps'))).toBe(0);
});
it('keeps one consistent catalog when two instances sync at once', async () => {
  await Promise.all([catalog.sync(), catalogWith(defaultCatalog).sync()]);
  expect(await count(muscleGroups)).toBe(12);
});
```

- [x] **Step 3:** Run `npm test -- catalog-file && npm run test:e2e -- exercises` → FAIL.
- [x] **Step 4:** Implement. Add `test/support/app.ts` `createTestApp({ clock? }): Promise<TestApp>` (builds `AppModule`, an optional fixed `CLOCK` override, and the same global setup as `main.ts`) and `fixedClock(iso)`. Extract that global setup into `configureApp(app)` so both use it. `ConfigModule` validates the environment when `AppModule` is imported, so a Vitest setup file (`test/support/env.ts`) sets `DATABASE_URL` from `inject('databaseUrl')` and `LOG_LEVEL=silent` (added to the allowed levels) before each e2e file's imports.
- [x] **Step 5:** Run → PASS.
- [ ] **Step 6:** Ask, then commit: `[Feat] Add configurable exercise catalog with muscle group tables`.

### Task 8: Users API

**Files:**
- Create: `src/users/users.schemas.ts`, `src/users/users.repository.ts`, `src/users/users.service.ts`, `src/users/users.controller.ts`, `src/users/users.module.ts`, `src/database/pg-errors.ts` (`pgErrorCode`, unwrapping Drizzle's `cause`)
- Test: `src/users/users.schemas.spec.ts`, `test/users.e2e-spec.ts`

**Interfaces:**
- Consumes: `isValidTimeZone`, `ZodValidationPipe`, `NotFoundError`, `ConflictError`, `Db`.
- Produces: `userIdParamsSchema`, `z.strictObject({ userId })` with `/^[A-Za-z0-9_-]{1,64}$/` (an object, so a bad id is reported at path `userId`), reused by every `/users/:userId/...` route; `createUserSchema` → `{ id: string; name?: string (trimmed 1–100); timezone?: string (valid IANA) }`; `updateUserSchema` → `{ name?: string; timezone?: string }` with at least one key (refinement, path `''`). Both `.strict()`. Invalid timezone message: `Timezone must be a valid IANA name, e.g. Asia/Ho_Chi_Minh`.
- Produces: `type UserRow = { id: string; name: string | null; timezone: string; createdAt: Date; updatedAt: Date }`; `type UserView = { id: string; name: string | null; timezone: string; createdAt: string; updatedAt: string }`.
- Produces: `UsersService` (exported by `UsersModule`) with `create(body): Promise<UserView>` (insert; Postgres unique violation `23505` → `ConflictError('User already exists')`), `get(id): Promise<UserView>`, `update(id, body): Promise<UserView>` (sets `updated_at = now()`), and `requireUser(id: string): Promise<UserRow>` (throws `NotFoundError('User not found')`), used by workouts and PRs.
- Produces: `POST /users` → `201 { data: UserView }`; `GET /users/:userId` → `200 { data: UserView }`; `PATCH /users/:userId` → `200 { data: UserView }`.

- [x] **Step 1: Write failing schema tests:** missing `id` → path `id`; `id: 'bad id!'` → path `id`; `timezone: 'Mars/Base'` → path `timezone` with the message above; `name: '   '` → path `name`; empty update body → error; extra key → `unrecognized_keys`.
- [x] **Step 2: Write failing integration tests** `test/users.e2e-spec.ts`:

```ts
it('creates a user with the default timezone', async () => {
  const { body } = await request(app).post('/users').send({ id: 'u1', name: 'Lan' }).expect(201);
  expect(body.data).toMatchObject({ id: 'u1', name: 'Lan', timezone: 'Asia/Ho_Chi_Minh' });
});
it('returns 409 for an existing id', async () => {
  await request(app).post('/users').send({ id: 'u1' }).expect(201);
  const res = await request(app).post('/users').send({ id: 'u1' }).expect(409);
  expect(res.body.error).toBe('CONFLICT');
});
it('lets exactly one of several concurrent creates win', async () => {
  const codes = (await Promise.all([1, 2, 3, 4, 5].map(() => request(app).post('/users').send({ id: 'race' })))).map((r) => r.status);
  expect(codes.filter((c) => c === 201)).toHaveLength(1);
  expect(codes.filter((c) => c === 409)).toHaveLength(4);
});
it('updates the timezone', async () => {
  await request(app).post('/users').send({ id: 'u1' });
  const { body } = await request(app).patch('/users/u1').send({ timezone: 'Europe/London' }).expect(200);
  expect(body.data.timezone).toBe('Europe/London');
});
it('returns 404 for an unknown user', async () => {
  const res = await request(app).get('/users/ghost').expect(404);
  expect(res.body).toMatchObject({ error: 'NOT_FOUND', message: 'User not found' });
});
```

- [x] **Step 3:** Run `npm test -- users.schemas && npm run test:e2e -- users` → FAIL.
- [x] **Step 4:** Implement.
- [x] **Step 5:** Run → PASS.
- [ ] **Step 6:** Ask, then commit: `[Feat] Add users API with timezone`.

### Task 9: Request schemas for workouts

**Files:**
- Create: `src/workouts/workouts.schemas.ts`
- Test: `src/workouts/workouts.schemas.spec.ts`

**Interfaces:**
- Consumes: `UNIT_CODES`, `isValidIsoDate`, `parseUtcInstant`, `buildMuscleGroupFilter`, `Clock` (the future check takes `now` as a parameter).
- Produces: `buildLogWorkoutsSchema(now: Date)` → `{ entries: Array<{ performedAt: Date; exerciseName: string; sets: Array<{ reps: number; weight: number; unit: Unit }> }> }` with limits from spec §6.5: entries 1–100, `exerciseName` a text field (Task 17) of 1–100 characters, sets 1–50, reps integer 1–1000, weight finite ≥ 0 with at most 1 decimal place, weight converted to kg ≤ 1000, `performedAt` accepted by `parseUtcInstant` (message `performedAt must be a UTC timestamp like 2026-12-16T23:00:00Z`) ≥ `2000-01-01T00:00:00Z` (message `performedAt must be on or after 2000-01-01`) and ≤ `now + 5 minutes` (message `performedAt cannot be in the future`); `buildHistoryQuerySchema(getMuscleGroupCodes: () => readonly string[])` → `{ exercise?: string (1–100); muscleGroup?: string (a known code); from?: IsoDate; to?: IsoDate; unit?: Unit; limit: number (1–100, default 20, coerced); cursor?: string }`, with a refinement that `from ≤ to` when both are present (path `to`). Unknown keys are rejected (`.strict()`).
- The unsupported unit message lists the valid units from the registry: `Unit must be one of: kg, lb`.
- Produces: `idempotencyKeySchema`, `z.object({ 'idempotency-key': … })` over the request headers (other headers ignored), the value optional and matching `/^[\x21-\x7E]{1,255}$/`, so errors have path `idempotency-key`.
- Produces: pure `toKg`/`fromKg` exported from `src/units/unit-converter.ts` (the class delegates to them), so the schema checks the kg-equivalent limit without naming unit factors.
- Produces types: `type LogWorkoutsBody = z.infer<ReturnType<typeof buildLogWorkoutsSchema>>`, `type HistoryQuery = z.infer<ReturnType<typeof buildHistoryQuerySchema>>`.

- [x] **Step 1: Write the failing tests** as a table, each asserting the error `path` (use `ZodValidationPipe` to get formatted paths):

| Input | Expected path / code |
|---|---|
| `entries: []` | `entries` / `too_small` |
| `performedAt: null` | `entries[0].performedAt` |
| `performedAt: '2026-02-30T10:00:00Z'` | `entries[0].performedAt` |
| `performedAt: '2026-12-17T06:00:00+07:00'` (offset) | `entries[0].performedAt` |
| `performedAt: '2026-12-17'` (day only) | `entries[0].performedAt` |
| `performedAt` = now + 6 minutes | `entries[0].performedAt` |
| `performedAt: '1999-12-31T23:59:59Z'` | `entries[0].performedAt` |
| `sets: []` | `entries[0].sets` / `too_small` |
| `reps: -1`, `reps: 0`, `reps: 2.5` | `entries[0].sets[0].reps` |
| `weight: -5` | `entries[0].sets[0].weight` |
| `weight: 2500, unit: 'lb'` (1134 kg) | `entries[0].sets[0].weight` |
| `unit: 'stone'` | `entries[0].sets[0].unit`, message `Unit must be one of: kg, lb` |
| `exerciseName: '   '` | `entries[0].exerciseName` |
| extra key `foo` | `foo` / `unrecognized_keys` |
| history `from=2026-12-10&to=2026-12-01` | `to` |
| history `limit=0`, `limit=101` | `limit` |
| history `muscleGroup=chst` (codes `() => ['chest', 'back']`) | `muscleGroup`, message `muscleGroup must be one of: back, chest` |
| `Idempotency-Key` empty, 256 characters, or containing a space | `idempotency-key` |

  Plus one valid body with mixed units parsing successfully, `performedAt` = now + 4 minutes accepted, and `limit` defaulting to 20.
- [x] **Step 2:** Run `npm test -- workouts.schemas` → FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run → PASS.
- [ ] **Step 5:** Ask, then commit: `[Feat] Add validation schemas for workout logging and history`.

### Task 10: Log workouts (POST)

**Files:**
- Create: `src/workouts/workouts.repository.ts`, `src/workouts/workouts.service.ts`, `src/workouts/workouts.controller.ts`, `src/workouts/workouts.module.ts`, `src/workouts/idempotency.ts`, `src/workouts/workout-views.ts` (`toEntryView`, the entry response mapping shared with history)
- Test: `src/workouts/idempotency.spec.ts`, `test/log-workouts.e2e-spec.ts`

**Interfaces:**
- Consumes: `UsersService.requireUser`, `ExerciseCatalogService.resolveOrCreate`, `UnitConverter`, `buildLogWorkoutsSchema`, `localDate`, `CLOCK`.
- Produces: `type WorkoutEntryView = { id: string; performedAt: string; date: IsoDate; exercise: { id: string; name: string; muscleGroups: string[] }; sets: Array<{ setNumber: number; reps: number; weight: number; unit: Unit }> }`. Reused by history (Task 11).
- Produces (`idempotency.ts`): `requestHash(body: unknown): string`, SHA-256 hex of the body as JSON with object keys sorted recursively (array order kept). Unit test: the same body with keys in another order hashes the same; a changed set doesn't.
- Produces: `WorkoutsService.log(userId: string, body: LogWorkoutsBody, idempotencyKey?: string): Promise<{ data: WorkoutEntryView[]; replayed: boolean }>` (`requireUser` first; then one `db.transaction`). With a key, the transaction starts with `INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES (…) ON CONFLICT DO NOTHING RETURNING key`. No row back means the key exists (a concurrent holder is waited out by the primary key): select it; a different `request_hash` → `ConflictError('Idempotency-Key was already used with a different request')`; the same hash → return the stored `response` with `replayed: true` and write nothing. Otherwise: resolve exercises, multi-row insert of entries `RETURNING id`, one multi-row insert of all sets with denormalized `user_id`, `exercise_id`, `performed_at`, `weight_kg`, and, with a key, `UPDATE idempotency_keys SET response = …` before commit. A failed transaction rolls the key back too, so the client can retry with it.
- Produces: `toEntryView(entry, timeZone, units, targetUnit): WorkoutEntryView` in `workout-views.ts`, shared with history; `date = localDate(performedAt, timeZone)`; the `targetUnit` is `undefined` here (as entered).
- `ExerciseCatalogService.resolveOrCreate` inserts missing exercises in sorted name order, so concurrent requests adding the same new exercises in different orders lock rows in one order and can't deadlock. A stress test (concurrent requests with the names in opposite orders) covers it; it failed without the sort.
- `POST /users/:userId/workouts` → `201 { data: WorkoutEntryView[] }`, entries in request order. The controller builds the body pipe per request with `clock.now()`, reads the optional `Idempotency-Key` header through `idempotencyKeySchema`, and sets `Idempotent-Replayed: true` on a replay.

- [x] **Step 1: Write the failing integration tests:**

```ts
it('logs several exercises in one request with mixed units', async () => {
  const res = await post('u1', { entries: [
    { performedAt: '2026-12-15T01:00:00Z', exerciseName: 'bench  press', sets: [{ reps: 5, weight: 100, unit: 'kg' }, { reps: 8, weight: 185, unit: 'lb' }] },
    { performedAt: '2026-12-15T01:30:00Z', exerciseName: 'Deadlift', sets: [{ reps: 3, weight: 180, unit: 'kg' }] } ] }).expect(201);
  expect(res.body.data).toHaveLength(2);
  expect(res.body.data[0].exercise.name).toBe('Bench Press');
  expect(res.body.data[0].sets[1]).toEqual({ setNumber: 2, reps: 8, weight: 185, unit: 'lb' });
  const [stored] = await db.select().from(workoutSets).where(eq(workoutSets.setNumber, 2));
  expect(stored.weightKg).toBeCloseTo(83.9146, 4);
});
it('reports the local day in the user\'s timezone', async () => {
  // u1 is Asia/Ho_Chi_Minh, u-london is Europe/London
  const entry = { ...validEntry, performedAt: '2026-12-16T23:00:00Z' };
  expect((await post('u1', { entries: [entry] })).body.data[0]).toMatchObject({ performedAt: '2026-12-16T23:00:00.000Z', date: '2026-12-17' });
  expect((await post('u-london', { entries: [entry] })).body.data[0].date).toBe('2026-12-16');
});
it('returns 404 for an unknown user and saves nothing', async () => {
  await post('ghost', { entries: [validEntry] }).expect(404);
  expect(await count(workoutEntries)).toBe(0);
});
it('saves nothing when any entry is invalid', async () => {
  const res = await post('u1', { entries: [validEntry, { ...validEntry, sets: [] }] }).expect(400);
  expect(res.body.details[0].path).toBe('entries[1].sets');
  expect(await count(workoutEntries)).toBe(0);
});
it('rolls back when the database fails mid-request', async () => {
  vi.spyOn(repo, 'insertSets').mockRejectedValueOnce(new Error('db down'));
  await post('u1', { entries: [validEntry] }).expect(500);
  expect(await count(workoutEntries)).toBe(0);
});
it('keeps every log when the same user logs the same exercise concurrently', async () => {
  await Promise.all(Array.from({ length: 10 }, () => post('u1', { entries: [{ ...validEntry, exerciseName: 'Brand New Lift' }] }).expect(201)));
  expect(await count(workoutEntries)).toBe(10);
  expect(await countWhere(exercises, eq(exercises.normalizedName, 'brand new lift'))).toBe(1);
});
it('saves a request retried with the same Idempotency-Key once', async () => {
  const first = await post('u1', { entries: [validEntry] }).set('Idempotency-Key', 'k1').expect(201);
  const again = await post('u1', { entries: [validEntry] }).set('Idempotency-Key', 'k1').expect(201);
  expect(again.body).toEqual(first.body);
  expect(again.headers['idempotent-replayed']).toBe('true');
  expect(await count(workoutEntries)).toBe(1);
});
it('returns 409 when an Idempotency-Key is reused with a different body', async () => {
  await post('u1', { entries: [validEntry] }).set('Idempotency-Key', 'k1').expect(201);
  const res = await post('u1', { entries: [{ ...validEntry, exerciseName: 'Deadlift' }] }).set('Idempotency-Key', 'k1').expect(409);
  expect(res.body.error).toBe('CONFLICT');
});
it('saves once when concurrent requests share an Idempotency-Key', async () => {
  const res = await Promise.all(Array.from({ length: 5 }, () => post('u1', { entries: [validEntry] }).set('Idempotency-Key', 'k2')));
  expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
  expect(await count(workoutEntries)).toBe(1);
});
it('scopes Idempotency-Key per user', ...);   // the same key for u1 and u-london saves both
it('rejects a malformed JSON body with the standard error shape', async () => {
  const res = await request(app).post('/users/u1/workouts').set('content-type', 'application/json').send('{"entries":').expect(400);
  expect(res.body).toMatchObject({ error: 'VALIDATION_ERROR', message: 'Malformed JSON body' });
});
it('rejects an invalid userId', () => post('bad id!', { entries: [validEntry] }).expect(400));
it('rejects a body over 1 MB', () => post('u1', { entries: [], pad: 'x'.repeat(1_100_000) }).expect(413));
```

- [x] **Step 2:** Run `npm run test:e2e -- log-workouts` → FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run → PASS.
- [ ] **Step 5:** Ask, then commit: `[Feat] Add bulk workout logging with idempotency keys`.

### Task 11: Workout history (GET)

**Files:**
- Modify: `src/workouts/workouts.repository.ts`, `src/workouts/workouts.service.ts`, `src/workouts/workouts.controller.ts`
- Test: `test/workout-history.e2e-spec.ts`

**Interfaces:**
- Consumes: `UsersService.requireUser`, `buildHistoryQuerySchema` (built once with `() => catalog.muscleGroupCodes()`), `ExerciseCatalogService.findIds`, `decodeCursor`/`encodeCursor`, `UnitConverter.present`, `WorkoutEntryView`.
- Produces: `WorkoutsService.history(userId: string, q: HistoryQuery): Promise<{ data: WorkoutEntryView[]; pagination: { limit: number; nextCursor: string | null; hasMore: boolean }; message: string | null }>`.
- `GET /users/:userId/workouts` returns that object with `200`.

Keyset query (the part the signature doesn't determine):

```sql
SELECT ... FROM workout_entries e
WHERE e.user_id = $userId
  AND ($ids IS NULL OR e.exercise_id = ANY($ids))
  AND ($from IS NULL OR e.performed_at >= ($from::timestamp AT TIME ZONE $tz))
  AND ($to IS NULL OR e.performed_at < (($to::date + 1)::timestamp AT TIME ZONE $tz))
  AND ($cursor IS NULL OR (e.performed_at, e.id) < ($cursorAt, $cursorId))
ORDER BY e.performed_at DESC, e.id DESC
LIMIT $limit + 1
```

  The cursor predicate binds its values as `$cursorAt::timestamptz` and `$cursorId::bigint`; `EXPLAIN` on 60k entries shows the row comparison and both day bounds as index conditions on `workout_entries_user_history_idx`. Exercises for the page are loaded with `ExerciseCatalogService.findByIds`.

  `$tz` is `user.timezone` from `requireUser`. Build the optional predicates conditionally in Drizzle rather than with `IS NULL` guards, so the planner picks the right index. If `findIds` returns `[]`, return the empty result without querying entries. Then load sets for the page with `entry_id = ANY(...) ORDER BY entry_id, set_number`, plus exercises by id. Cursors are encoded and decoded with `cursorFilterKey({ exercise, muscleGroup, from, to })` of the request.

- [x] **Step 1: Write the failing integration tests:**

```ts
it('returns newest first with sets, in the requested unit', ...);    // unit=lb on a kg set → converted, 2 dp
it('filters by partial, case-insensitive exercise name', ...);       // exercise=BENCH matches "Bench Press" and "Incline Bench Press"
it('treats % and _ in the exercise filter literally', ...);           // exercise=%25 → [] with message
it('filters by muscle group from the catalog', ...);                  // muscleGroup=hamstrings matches Deadlift, not Bench Press
it('rejects an unknown muscle group', ...);                            // muscleGroup=chst → 400, path muscleGroup
it('filters by inclusive local-day range', ...);                      // from=to=2026-12-15 returns only that local day
it('uses the user\'s timezone for day filters', ...);                 // 2026-11-30T18:00:00Z is in from=2026-12-01 for Ho Chi Minh, not for London
it('orders same-day workouts by when they happened', ...);             // evening logged first, morning second → evening listed first
it('follows a timezone change with no data change', ...);              // PATCH timezone to Europe/London → the same entry's date moves from 2026-12-01 to 2026-11-30
it('returns 404 for an unknown user', ...);
it('walks 45 entries at the same moment in pages of 20 without gaps or repeats', async () => {
  // seed 45 entries with performedAt 2026-12-15T01:00:00Z
  const ids = []; let cursor;
  do { const res = await get('u1', { limit: 20, cursor }); ids.push(...res.body.data.map((e) => e.id)); cursor = res.body.pagination.nextCursor; } while (cursor);
  expect(ids).toHaveLength(45); expect(new Set(ids).size).toBe(45);
});
it('returns 200 with an empty list and a message when nothing matches', async () => {
  const res = await get('u1', { from: '2020-01-01', to: '2020-01-31' }).expect(200);
  expect(res.body).toMatchObject({ data: [], pagination: { nextCursor: null, hasMore: false }, message: 'No workouts found for the given filters' });
});
it('matches aliases and normalizes the search text', ...);           // exercise=barbell finds Bench Press (alias); exercise=bench%20%20press finds it too
it('accepts a muscle group filter on the first request after startup', ...); // fresh app, muscleGroup=chest → 200
it('rejects a cursor reused with different filters', ...);           // nextCursor from exercise=bench sent with exercise=squat → 400, path cursor
it('rejects a tampered cursor', async () => {
  const res = await get('u1', { cursor: 'abc' }).expect(400);
  expect(res.body.details[0].path).toBe('cursor');
});
it('never returns another user\'s entries', ...);
```

- [x] **Step 2:** Run `npm run test:e2e -- workout-history` → FAIL.
- [x] **Step 3:** Implement.
- [x] **Step 4:** Run → PASS.
- [ ] **Step 5:** Ask, then commit: `[Feat] Add workout history with filters and cursor pagination`.

### Task 12: Personal records (GET)

**Files:**
- Create: `src/personal-records/personal-records.schemas.ts`, `src/personal-records/personal-records.repository.ts`, `src/personal-records/personal-records.service.ts`, `src/personal-records/personal-records.controller.ts`, `src/personal-records/personal-records.module.ts`, `src/database/local-days.ts` (`onOrAfterLocalDay`, `onOrBeforeLocalDay`: the `AT TIME ZONE` bounds, shared with history)
- Modify: `src/common/clock.ts` (adds `fixedClock(iso)`, used by unit tests and re-exported by `test/support/app.ts`)
- Test: `src/personal-records/personal-records.schemas.spec.ts`, `src/personal-records/personal-records.service.spec.ts`, `test/personal-records.e2e-spec.ts`

**Interfaces:**
- Consumes: `UsersService.requireUser`, `resolvePeriods`, `CLOCK`, `localDate`, `ExerciseCatalogService.findByName`, `UnitConverter`, `userIdParamsSchema`.
- Produces: `prQuerySchema` → `{ exercise: string (required, 1–100); unit: Unit (default BASE_UNIT); from?, to?, compareFrom?, compareTo? }`. Refinements: `from`/`to` both or neither (path `to`, or `from`); `compareFrom`/`compareTo` both or neither; compare dates only with `from`/`to`; each range ordered.
- Produces type: `type PrQuery = z.infer<typeof prQuerySchema>`.
- Produces: `type Metric = 'maxWeight' | 'maxVolume' | 'bestEstimated1RM'` mapped to columns `weight_kg`, `volume_kg`, `e1rm_kg`.
- Produces: `PersonalRecordsRepository.best(userId: string, exerciseId: number, metric: Metric, range: DateRange | null, timeZone: string): Promise<BestSetRow | null>` where `BestSetRow = { weight: number; unit: Unit; weightKg: number; reps: number; performedAt: Date; valueKg: number }`. The range (local days) becomes UTC bounds with `AT TIME ZONE` as in Task 11; ordering is `ORDER BY <column> DESC, performed_at ASC, id ASC LIMIT 1`.
- Produces: `PersonalRecordsService.get(userId: string, q: PrQuery)` → `{ data, message }` as in spec §6.5. It calls `requireUser`, then `resolvePeriods(q, clock.today(user.timezone))`. Each record is `{ value, reps, weight, performedAt, date }` with `date = localDate(performedAt, user.timezone)`: `weight` comes from `UnitConverter.present`; `maxWeight.value` equals that weight; volume and estimated 1RM values are `round2(fromKg(valueKg, unit))`, converted from the stored kg metric rather than multiplied from an already rounded weight. `change[metric] = round2(current.value − previous.value)`, or `null` if either is missing; `change` is absent when there is no `previous`. `message` is `"No sets logged for this exercise"` when `allTime` has no records, and otherwise `null`. `exercise` is `null` when the name matches no exercise.

- [x] **Step 1: Write failing schema tests:** `from` without `to` → path `to`; `compareFrom` without `from`/`to` → error; `compareFrom > compareTo` → path `compareTo`; missing `exercise` → path `exercise`; `unit=stone` → path `unit`.
- [x] **Step 2: Write failing service unit tests** with a fake repository, fake users service and fixed clock: `change` arithmetic; `null` change when one period is empty; volume `value` converted to lb from the kg metric (8 × 185 lb read in lb is exactly 1480; read in kg it is 671.32); previous period omitted when only `from`/`to` are given.
- [x] **Step 3: Write failing integration tests:**

```ts
// clock fixed to 2026-12-17T05:00:00Z; u1 is Asia/Ho_Chi_Minh; seed u1 Bench Press (performedAt at 03:00Z, 10:00 local):
//   2026-11-10: 100 kg × 5, 90 kg × 10      2026-12-05: 102.5 kg × 3, 100 lb × 12
//   2026-12-12: 102.5 kg × 3 (ties the 12-05 weight)
it('returns all-time PRs with the date each was first achieved', async () => {
  const { body } = await get('u1', { exercise: 'bench press' }).expect(200);
  expect(body.data.allTime.maxWeight).toEqual({ value: 102.5, reps: 3, weight: 102.5, performedAt: '2026-12-05T03:00:00.000Z', date: '2026-12-05' });
  expect(body.data.allTime.maxVolume).toMatchObject({ value: 900, date: '2026-11-10' });
  expect(body.data.allTime.bestEstimated1RM).toMatchObject({ value: 120, date: '2026-11-10' });
});
it('compares this month with last month by default', async () => {
  const { body } = await get('u1', { exercise: 'bench press' });
  expect(body.data.current.from).toBe('2026-12-01'); expect(body.data.previous.to).toBe('2026-11-30');
  expect(body.data.change.maxWeight).toBe(2.5);
});
it('counts a set by its local day in the user\'s timezone', async () => {
  // u3 (Asia/Ho_Chi_Minh): 110 kg × 1 at 2026-11-30T18:00:00Z, which is 2026-12-01 01:00 local
  const { body } = await get('u3', { exercise: 'bench press' });
  expect(body.data.current.records.maxWeight).toMatchObject({ weight: 110, date: '2026-12-01' });
  expect(body.data.previous.records).toBeNull();
});
it('returns 404 for an unknown user', () => get('ghost', { exercise: 'bench press' }).expect(404));
it('compares on kg so 100 lb does not beat 60 kg', async () => {
  // u2: 60 kg × 1 and 100 lb × 1
  const { body } = await get('u2', { exercise: 'bench press' });
  expect(body.data.allTime.maxWeight).toMatchObject({ weight: 60 });
});
it('converts every record to lb on request', ...);
it('returns 200 with null records and a message for an exercise never logged', async () => {
  const { body } = await get('u1', { exercise: 'Zercher Squat' }).expect(200);
  expect(body.data.allTime).toEqual({ maxWeight: null, maxVolume: null, bestEstimated1RM: null });
  expect(body.message).toBe('No sets logged for this exercise');
});
it('counts bodyweight sets as records of 0', ...);   // only 0 kg sets → every record value 0, not null
it('puts the payload under data', ...);   // body has data and message, nothing else at the top level
it('resolves aliases', ...);   // exercise=barbell bench press → same PRs
it('supports custom ranges with an explicit comparison', ...);
```

- [x] **Step 4:** Run `npm test -- personal-records && npm run test:e2e -- personal-records` → FAIL.
- [x] **Step 5:** Implement. Run the three `best` queries per period with `Promise.all`. Check with `EXPLAIN` that each is an `Index Only Scan`. (Checked on scratch data: a range query is an `Index Only Scan` with 0 heap fetches; the all-time query picked a sequential scan there only because one user's one exercise was the whole table. Task 14 re-checks on the 50k seed.)
- [x] **Step 6:** Run → PASS.
- [ ] **Step 7:** Ask, then commit: `[Feat] Add personal records with period comparison`.

## Phase 4 — Production readiness and documentation

### Task 13: Docker image and full compose stack

**Files:**
- Create: `Dockerfile`, `.dockerignore`, `docker/entrypoint.sh`, `src/database/seed-demo-user.ts`
- Modify: `docker-compose.yml`, `.env.example`

**Interfaces:**
- Produces: a multi-stage image (`node:22-alpine`; build stage runs `npm ci && npm run build`; runtime stage has production deps only, runs as the `node` user, copies `dist`, `drizzle` and `config`). The entrypoint runs `node dist/database/migrate.js`; then, when `SEED_DEMO_USER=true`, `node dist/database/seed-demo-user.js` (`INSERT INTO users (id, name) VALUES ('demo-client', 'Demo client') ON CONFLICT DO NOTHING`); then `exec node dist/main.js`.
- Produces: compose `app` service with `depends_on: postgres: condition: service_healthy`, port `3000:3000`, env from `.env.example` defaults (`NODE_ENV=production`, `SEED_DEMO_USER=true`), and a healthcheck on `/health`. `init: true` so signals reach the service and it shuts down cleanly; `DatabaseModule` logs `{ event: 'shutdown', signal }` once the pool is closed.
- Produces: `seedDemoUser(databaseUrl)` exported from `seed-demo-user.ts`, covered by `test/seed-demo-user.e2e-spec.ts` (idempotent; leaves an existing `demo-client` unchanged).

- [x] **Step 1:** Write the Dockerfile, entrypoint and compose changes.
- [x] **Step 2:** Verify from a clean state: `docker compose down -v && docker compose up --build -d`, then `curl -fs localhost:3000/health` → `200`; `GET /users/demo-client` returns the demo client; POST a sample workout for it and GET it back; `docker compose logs app` shows JSON log lines with `requestId`; `docker compose stop app` logs a clean shutdown.
- [ ] **Step 3:** Ask, then commit: `[Feat] Add Docker image and compose stack`.

### Task 14: Seed data and performance check at 50k entries

**Files:**
- Create: `scripts/seed.ts`, `scripts/bench.ts`, `scripts/cli.ts` (arguments, app context, seeded random), `tsconfig.scripts.json`
- Modify: `package.json` (scripts `build:scripts`, `seed`, `bench`; lint and format include `scripts/`), `.gitignore` (`dist-scripts`)
- The scripts run the real Nest services through `NestFactory.createApplicationContext`. Nest's injection needs `emitDecoratorMetadata`, which esbuild-based runners (tsx) don't emit, so they are compiled with `tsc -p tsconfig.scripts.json` and run with `node`. The bench records the SQL the services send and runs `EXPLAIN (ANALYZE, BUFFERS)` on exactly those statements.

**Interfaces:**
- Consumes: `Db`, `ExerciseCatalogService` data (reads `config/exercises.json` directly), `normalizeExerciseName`.
- Produces: `npm run seed -- --user=bench-user --entries=50000` upserts the user (timezone `Asia/Ho_Chi_Minh`), then inserts entries with `performed_at` at random times spread over 3 years across 15 exercises, 1–5 sets each, 80% kg / 20% lb, in batches of 1,000 inside transactions, then runs `VACUUM ANALYZE` on the workout tables so PR queries can use index-only scans; it is idempotent per user (deletes that user's workout rows first). `npm run bench` runs each query 50 times after 5 warm-ups and prints p50/p95 in ms, plus `EXPLAIN (ANALYZE, BUFFERS)` for each: history page 1, history page 100 (by following cursors), history with `exercise=bench` and with `muscleGroup=chest` (page 1 and page 100 each), history with a `from`/`to` day range, PR default comparison.

- [x] **Step 1:** Implement both scripts.
- [x] **Step 2:** Run against the compose database. Target: every p95 under 50 ms, and every plan uses an index (no `Seq Scan` on `workout_entries` or `workout_sets`), and the PR queries show `Index Only Scan`. If a target is missed, stop and report the plan before changing indexes.
- [x] **Step 3:** Save the output to `docs/performance.md` (timings table plus trimmed plans, with the machine noted).
- [ ] **Step 4:** Ask, then commit: `[Test] Add 50k-entry seed and query benchmarks`.

### Task 15: README and AI_WORKFLOW

**Files:**
- Modify: `README.md`, `AI_WORKFLOW.md`

- [x] **Step 1:** Write `README.md` with these sections: Overview; Architecture (Mermaid diagram of modules and request flow); Running locally (`docker compose up`, a quick start that uses `demo-client` or creates a user first, and the non-Docker steps); Configuration (env table); API reference (users, workout, exercise and muscle group endpoints, each with request and response examples, query parameters, and an error code table; a note that a workout's day is sent as the `performedAt` UTC instant, with date pickers sending local noon; the `Idempotency-Key` header); Data model and indexing (tables, why muscle groups are a lookup and join table, why the set columns are denormalized, generated columns, every index and the query it serves); Timezone strategy (UTC `timestamptz` storage, per-user timezone with the Ho Chi Minh default, local days computed on read, what happens on a timezone change; summarize and link `docs/engineering/0001` and `0002`); Concurrency; Performance (link to `docs/performance.md` with headline numbers); Design decisions and trade-offs (including Epley at 1 rep, bodyweight sets as records of 0, the curated `/exercises` list, idempotency keys (0004), cursors bound to filters, Drizzle, NestJS 12 without nestjs-zod); What would change at scale (stored all-time PRs, a scheduled purge of idempotency keys older than 24 hours, read replicas, partitioning `workout_sets` by user hash, a catalog admin API, caching PRs); Testing (how to run, what each layer covers).
- [x] **Step 2:** Update `AI_WORKFLOW.md` with what the implementation tasks added: new wrong or suboptimal outputs and rejected suggestions from `## Notes`, and any change to the tools or prompting approach. Content comes from the user's real notes; ask the user to fill any gaps rather than inventing them.
- [x] **Step 3:** Verify every command in the README by running it from a fresh clone (`git clone . /tmp/<scratch>/check && cd … && docker compose up --build`), and that every curl example returns what the README shows.
- [x] **Step 4:** Run the full suite: `npm run lint && npm run build && npm test && npm run test:e2e` → all pass.
- [ ] **Step 5:** Ask, then commit: `[Docs] Add README and AI workflow notes`.

### Task 16: CI/CD

**Files:**
- Create: `.github/workflows/ci.yml`, `docs/engineering/0005-ci-cd.md`
- Modify: `package.json` (script `format:check`), `README.md` (CI/CD under Testing), `docs/engineering/README.md`

**Interfaces:**
- Produces: a workflow on pull requests to `main`, pushes to `main` and manual runs, with jobs `checks` (format, lint, build, scripts typecheck, unit tests with coverage), `e2e` (every integration test, real PostgreSQL 17 through Testcontainers), `smoke` (`docker compose up --build --wait`, `GET /users/demo-client`, k6 smoke profile) and `publish` (push to `main` only, after the other three: image to `ghcr.io/<owner>/workout-logging` tagged `sha-<short sha>` and `latest`). Only `publish` has `packages: write`.

- [x] **Step 1:** Write the workflow, the decision doc and the docs changes.
- [x] **Step 2:** Run every job's commands locally and lint the workflow with actionlint.
- [ ] **Step 3:** Push a branch, open a pull request and confirm every job passes on GitHub.
- [ ] **Step 4:** Ask, then commit: `[Feat] Add CI/CD workflow with GHCR publishing`.

### Task 17: API messages and error boundaries

Added after an audit of every error path, from the HTTP layer down to Postgres. Spec §6.5 (`/health`) and §6.6 describe the result.

**Files:**
- Create: `src/common/api-messages.ts`, `src/common/fields.ts`, `src/common/fields.spec.ts`, `src/exercises/exercises.schemas.spec.ts`, `test/health.e2e-spec.ts`
- Modify: `src/common/errors.ts`, `src/common/all-exceptions.filter.ts`, `src/database/pg-errors.ts`, every controller (`@HttpCode`), every request schema, `src/exercises/muscle-group-filter.ts`, `src/health/health.controller.ts`, `src/health/database.health.ts`, the services that return messages, and the matching unit and e2e specs

**Interfaces:**
- Produces: `ERROR_CODES` (`VALIDATION_ERROR`, `NOT_FOUND`, `CONFLICT`, `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE`, `INTERNAL_ERROR`) with `type ErrorCode`, and `MESSAGES` grouped as `common`, `users`, `workouts`, `personalRecords`, `health`, `exercises`. Messages that include values are functions. `AppError.code` is an `ErrorCode`; status numbers use `HttpStatus`.
- Produces: `textField(field, { max, source })`: trimmed, `min(1)`, `max`, then one issue for control characters or lone surrogates (`<field> must not contain control characters or invalid Unicode`) or, failing that, for no visible character (`<field> must not be blank`). Used for `name`, `exerciseName` and the `exercise` and `search` filters.
- Produces: `typeError(field, expected, source)` for type issues: `<field> is required`, `<field> must be given only once` (a repeated query parameter), `<field> must be <expected>`; `objectError(message)` for bodies and items that aren't objects; `unitField(source)`; `isoDateField(field)` (`<field> must be a date like 2026-12-17`).
- Range rules name their bounds: `entries must have 1–100 items`, `reps must be a whole number from 1 to 1000`, `limit must be a whole number from 1 to 100`, `weight must be 0 or more`, `weight must have at most 1 decimal place`. An empty or overlong `cursor` is `cursor is not valid`.
- Cross-field range checks (`to` after `from`, `compareTo` after `compareFrom`) compare only real days, so a malformed day reports one error.
- Filter: body parser types `charset.unsupported` and `encoding.unsupported` → 415 `UNSUPPORTED_MEDIA_TYPE`; `request.aborted` and `request.size.invalid` → 400; a parser error with no type and status 400 (failed decompression) → 400 `Request body could not be read`. Other framework `HttpException`s get fixed messages by status, never their own message. Postgres `22021`/`22P05` → 400 `Request contains characters that are not allowed`.
- `GET /health`: `503` with the Terminus body when a check fails, returned by the controller so it never reaches the exception filter.

- [x] **Step 1:** Move every error code, status number and client-facing message into `api-messages.ts` and `HttpStatus`; add `@HttpCode` to every route. Existing tests pass unchanged.
- [x] **Step 2:** Write failing tests: every schema rule with its exact message (unit), every body parser error type and the Postgres backstop (filter unit), NUL in each of the five text inputs, `415` for charset and encoding, an undecompressible body, a non-object body, weight decimals, invisible names, the false range error, and `/health` `200` and `503` (e2e).
- [x] **Step 3:** Implement `fields.ts`, the schema changes, the filter changes and the health controller until they pass.
- [x] **Step 4:** Run `npm run lint && npm run build && npm test && npm run test:e2e` → all pass.
- [ ] **Step 5:** Ask, then commit.

### Task 18: Database timeouts and 503 when the database is unavailable

Added after a review of production readiness found that the pool had no limits: a slow, frozen or unreachable database left requests waiting without end, and normal requests answered `500` when it was down. Decision in [0006](../../engineering/0006-database-timeouts.md); spec §6.6 and §6.9 describe the result.

**Files:**
- Create: `src/database/pg-errors.spec.ts`, `src/database/pool-config.spec.ts`, `test/database-timeouts.e2e-spec.ts`
- Modify: `src/config/env.schema.ts`, `src/database/database.module.ts`, `src/database/pg-errors.ts`, `src/common/api-messages.ts`, `src/common/all-exceptions.filter.ts`, `scripts/cli.ts`, `test/support/app.ts`, and the matching unit specs

**Interfaces:**
- Env: `DB_POOL_MAX` (1–100, default 10), `DB_STATEMENT_TIMEOUT_MS` (5000), `DB_CONNECTION_TIMEOUT_MS` (3000), `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` (10000). Timeouts are whole milliseconds from 0 (off) to 600000.
- Produces: `poolConfig(config): PoolConfig` with `max`, `connectionTimeoutMillis`, `statement_timeout`, `idle_in_transaction_session_timeout`, and `query_timeout` = statement timeout + `QUERY_TIMEOUT_MARGIN_MS` (1000), or 0 when the statement timeout is 0.
- Produces: `isDatabaseUnavailable(error): boolean` and `databaseErrorCode(error): string | null`, which follow `cause` chains and `AggregateError`s. Unavailable: SQLSTATEs `57014`, `57P01`–`57P03`, `53300`, `25P03`, class `08`; socket codes such as `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`; and the pg and pg-pool messages `timeout exceeded when trying to connect`, `Connection terminated due to connection timeout`, `Connection terminated unexpectedly`, `Query read timeout`.
- Produces: `ERROR_CODES.SERVICE_UNAVAILABLE`, `MESSAGES.common.DATABASE_UNAVAILABLE`. The filter answers `503` with `Retry-After: 5` and logs `{ event: 'database_unavailable', requestId, code, err }` at `error`.
- Scripts: `appContext()` defaults `DB_STATEMENT_TIMEOUT_MS` to `0` and imports `AppModule` after setting its defaults, since the environment is validated on import.
- Test support: `createTestApp({ env })` overrides `ConfigService` with a validated environment.

- [x] **Step 1:** Write failing tests: env defaults, bounds and `0` (unit); `isDatabaseUnavailable` for each code and wrapper, and for real pg errors from local sockets (unit); the filter's `503`, `Retry-After` and log line, other database errors staying `500` (unit); session settings on the app's connections, a query waiting on a lock past a 200 ms statement timeout, a used-up pool of 1, each `503` then recovering, a timed-out log saving nothing (e2e).
- [x] **Step 2:** Implement the env schema, `poolConfig`, `isDatabaseUnavailable` and the filter branch until they pass. Confirm the e2e tests fail with `500` without the filter branch.
- [x] **Step 3:** Probe the compose stack under a scratch project name. Pausing PostgreSQL showed that a query already sent on an open connection waited forever, because PostgreSQL can't apply `statement_timeout` while frozen. Add the client-side `query_timeout` and recognize `Query read timeout`, with a test against the real driver.
- [x] **Step 4:** Re-probe: paused PostgreSQL → `503` in about 6 s on open connections and 3 s on new ones; stopped → `503` at once; `/health` `503`; invalid env values stop startup naming the key; a 50k seed runs with the statement timeout off.
- [x] **Step 5:** Run `npm run lint && npm run build && npm test && npm run test:e2e` → all pass.
- [ ] **Step 6:** Ask, then commit.
