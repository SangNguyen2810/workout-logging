# Workout logging service

Backend for a fitness coaching platform: clients log workouts, coaches browse history, and both see personal records and how they changed between periods. NestJS 12, TypeScript strict, PostgreSQL 17, Drizzle, Zod 4.

## Source of truth

Read these before planning, coding or reviewing. If they disagree with anything else, they win.

- `docs/engineering/`: decision records (`0001` date and time storage, `0002` `performedAt`, `0003` muscle groups, `0004` idempotent logging, `0005` CI/CD, `0006` database timeouts).
- `docs/superpowers/specs/2026-12-17-workout-logging-api-design.md`: the design spec.
- `docs/superpowers/plans/2026-12-17-workout-logging-api.md`: the implementation plan, built one task at a time.

## Settled decisions

These are decided. Build on them. Don't re-propose the alternatives unless asked.

- **Users.** `users` table: `id` text PK, optional `name`, `timezone` IANA `NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'`. `POST /users` (409 if the id exists), `GET` and `PATCH /users/:userId`, no delete. Workout, history and PR routes return 404 for an unknown user. Users are never auto-created.
- **Times.** Every stored time is `timestamptz`; there is no `DATE` column. Only `performed_at` is stored. The local day is computed on read from the user's current timezone. There is no server timezone setting. The `Clock` provides `now()` and `today(tz)`.
- **`performedAt` on the wire.** Strict UTC ending in `Z`; offsets are rejected; not before 2000-01-01 and at most 5 minutes in the future. Clients with only a day send local noon in the user's timezone. Responses include `performedAt` and the local `date`.
- **Day filters.** `from`, `to`, `compareFrom` and `compareTo` are local `YYYY-MM-DD` days, turned into UTC bounds in SQL with `AT TIME ZONE` so the `performed_at` indexes are used.
- **History order.** `performed_at DESC, id DESC`; the cursor is `(performedAt, id)`.
- **Muscle groups.** A `muscle_groups (code, name)` lookup table plus an `exercise_muscle_groups` join table, synced at startup from `config/exercises.json` under an advisory lock. An unknown `muscleGroup` filter returns 400 with the valid list. `GET /muscle-groups` lists them. `GET /exercises` lists only exercises from the config file (`in_catalog`).
- **Idempotent logging.** `POST /users/:userId/workouts` takes an optional `Idempotency-Key` header, stored per user in `idempotency_keys` with a hash of the body. A repeat replays the first response; the same key with a different body is `409`.
- **Response envelope.** Every success response puts its payload under `data`, with `message` beside it where the endpoint has one.
- **Errors and messages.** Every error code and client-facing message comes from `src/common/api-messages.ts`; status numbers use `HttpStatus`; every route declares `@HttpCode`. Every validation rule has its own message naming the field. Text inputs use `textField` (`src/common/fields.ts`). `/health` answers `503` in the Terminus shape when the database is down.
- **Database timeouts.** Every database wait has a limit (`DB_POOL_MAX`, `DB_STATEMENT_TIMEOUT_MS`, `DB_CONNECTION_TIMEOUT_MS`, `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS`; client-side `query_timeout` = statement timeout + 1 s). When the database times out or can't be reached, routes answer `503 SERVICE_UNAVAILABLE` with `Retry-After: 5` (`isDatabaseUnavailable` in `src/database/pg-errors.ts`); other database errors stay `500`. Long-running scripts turn the statement timeout off; migrations use their own client. See `0006`.

## Conventions

- **New significant decisions** get a numbered doc in `docs/engineering/`, listed in its README. It lists exactly the three best options, each with pros and cons, then the decision and its consequences. After a decision, update the spec and plan to match.
- **AI workflow log.** When AI output is wrong or suboptimal, or a suggestion is rejected, add a dated bullet under `## Notes` in `AI_WORKFLOW.md`. Only real events.
- **Commits.** Subject `[Type] Short summary` (e.g. `[Feat] Add unit registry`, `[Docs] ...`, `[Fix] ...`). No attribution trailers. Ask before every commit and push.
- **Wording.** Repo text reads as a real production service: describe things in product terms (coaches, clients, history, PRs).
- **Verification.** Run the relevant checks (lint, build, unit and e2e tests) and read the output before calling anything done. For error handling, also probe every boundary with hostile input against the running app (wrong types, missing and repeated fields, NUL and invisible characters, odd charsets and encodings, a failing database), not only the cases the plan lists.
