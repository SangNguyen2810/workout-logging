# AI workflow

How AI tools are used to build the workout logging service: which tools, where AI output was wrong or suboptimal and how it was corrected, which suggestions were rejected, and how prompts are structured.

## Tools

**Claude** (Claude Code in VS Code, Claude Opus model) with the **Superpowers** skill set. Claude works inside the repository: it reads the code and docs, proposes changes, edits files and runs commands. Every design decision, commit and push needs explicit approval first.

| Area | How AI is used |
| --- | --- |
| Architecture | Brainstorming the design spec (`docs/superpowers/specs/`), comparing approaches (data model, timezone strategy, muscle group storage), and writing engineering decision records (`docs/engineering/`) with three options each and their pros and cons. |
| Planning | Turning the approved spec into a task-by-task implementation plan (`docs/superpowers/plans/`), with interfaces, test cases and verification steps for each task. |
| Coding | Implementing one plan task at a time, test first, against the interfaces the plan defines. |
| Testing | Writing failing unit and integration tests before each implementation (red → green), and checking edge cases the spec calls out (timezone day boundaries, unit round-trips, cursor walks, concurrent writes). |
| Debugging | Reproducing a failure and finding its root cause before changing code. |
| Documentation | Design spec, plan, engineering docs, README and this file. Claude drafts; every doc is reviewed and changed before it's committed. |

Superpowers skills used:

- **brainstorming**: shapes the design through questions before anything is written.
- **writing-plans**: turns the spec into small, verifiable tasks.
- **test-driven-development** and **subagent-driven-development / executing-plans**: implement the plan task by task.
- **verification-before-completion**: no "done" claim without running the checks and reading the output.
- **systematic-debugging**: root cause first, then the fix.

## Where AI output was wrong or suboptimal

### 1. Workout times: the first designs didn't handle timezones well

**What the AI produced.** The first design stored the workout day as a Postgres `DATE` and took "today" from one server-wide `APP_TIMEZONE` setting. When asked whether dates should be stored in UTC, Claude defended that design. It did point out the flaw: with clients in different timezones, "today" and the "this month vs last month" comparison can be off by a day near midnight.

When I chose a per-user timezone in a new `users` table, Claude's next proposal stored **two** columns: `performed_at timestamptz` and a `performed_on DATE` computed on write. That's two values that must always agree, a migration whenever a user changes timezone, and an extra sort column for ordering within a day. One draft also had a confused bullet comparing index sizes of `timestamptz` and `date`, which was wrong and was removed in review.

**How it was corrected.** I asked why we don't use `timestamptz` for every time value. Storing only `performed_at` and computing the local day on read from the user's timezone turned out to be simpler on every count:

- One source of truth.
- No migration when a user changes timezone.
- Ordering within a day comes for free (`performed_at DESC, id DESC`).
- Day filters still use the index, because local day bounds are turned into constant UTC instants in SQL (`$from::timestamp AT TIME ZONE $tz`).

I also asked Claude to explain why `performedAt` needs to be stored at all, so the reasoning is written down. The result is recorded in [0001](docs/engineering/0001-date-time-storage.md) and [0002](docs/engineering/0002-performed-at.md), and the spec and plan were updated to match.

### 2. Muscle group tables: mistakes caught while applying the change

**What the AI produced.** When the muscle group lookup and join tables were applied to the spec and plan, two problems showed up:

- Claude inserted the new key decision as item 7 *above* item 6 in the spec's decision list.
- More important: the test helper in the plan that resets the database between tests truncated the `exercises` table. The app loads and syncs the exercise catalog once at startup, so every integration test after a reset would have run against an empty catalog. With the new `muscle_groups` and `exercise_muscle_groups` tables in the truncate list, it would have wiped those too. This had been in the earlier AI-generated plan and went unnoticed until the catalog design changed.

**How it was corrected.** The decision order was caught when re-reading the diff and fixed straight away. For the test reset, the catalog service got a public `sync()` method, called at startup and by integration suites after each reset, so tests always run against the real catalog. Both fixes are in the committed spec and plan.

### 3. A concurrency bug the first test couldn't catch

**What the AI produced.** The plan created exercises on the fly with `INSERT … ON CONFLICT DO NOTHING`, one name after another in request order. Two requests adding the same new exercises in opposite orders could each lock one row and wait for the other's: a deadlock, returned to the client as a `500`. The first regression test Claude wrote for it passed even without a fix. A single burst of concurrent requests rarely hits the timing window, so the test proved nothing.

**How it was corrected.** A regression test only counts once it has been seen failing. A heavier stress run reproduced the bug: without sorting, 6 of 120 concurrent requests failed with a deadlock. The fix inserts names in sorted order, so every transaction takes its locks in the same order. The test was rewritten to the heavier form and checked both ways: it fails without the sort and passes with it.

### 4. Green tests built on a wrong assumption

Twice, code matched its tests and the plan, yet behaved wrongly once the real app ran, because the tests shared the plan's wrong assumption:

- **The exception filter.** The plan assumed body parser errors reach the filter as raw parser errors. Nest's Express adapter wraps them in an `HttpException`, so malformed JSON came back with the parser's own message instead of "Malformed JSON body", and with `requestId: null`, because the body parser ran before the request id was assigned. The unit tests used the raw form, so they passed. Caught with curl against the built app. Fixed by reading the wrapped `cause` and assigning the request id in middleware ahead of the body parser. The wrapped form was added to the tests.
- **Replayed responses.** The spec stored the response of an idempotent request as `jsonb`, and the e2e test compared parsed bodies. `jsonb` re-sorts object keys, so a replay carried the same data in a different order, which a client comparing or hashing raw bodies would see as a different response. Caught while capturing real responses for the README. The column is now `json`, and the test compares the raw text. It was checked to fail on `jsonb` first.

**What changed in how I work.** Each task now ends with a check against the running service (curl, `docker compose` from a clean clone), not only the test suite.

### 5. The plan assumed an older framework scaffold

**What the AI produced.** The plan expected the NestJS 12 CLI to generate a CommonJS project with Jest and ESLint, as earlier versions did. It actually generates an ESM project with Vitest and oxlint, plus a hosted telemetry module (`@nestjs/observe`) that sends traces to a third-party service.

**How it was corrected.** Caught on the first task, before any feature code. Claude stopped, explained the difference and gave options. I kept Vitest and oxlint, because Jest needs workarounds to load ESM-only Nest packages, and dropped the telemetry module, because the service shouldn't send data to a third party by default. The spec and plan were updated to match.

## Rejected AI suggestions

### Muscle groups as an array attribute on `exercises`

**What the AI suggested.** The original design, drafted with Claude, stored muscle groups as an attribute on the exercise: `exercises.muscle_groups text[]` with a GIN index. The list of valid groups existed only as validation of the config file.

**Why I rejected it.** Muscle groups are part of the domain, not free text attached to an exercise. I asked for a separate table instead:

- **Integrity in the database.** With an array, a typo like `quad` instead of `quads` can be stored as a new, silently different group. With a `muscle_groups` table and an `exercise_muscle_groups` join table, foreign keys reject it.
- **Something the API can expose.** Each group gets a display name, and `GET /muscle-groups` can list them for client pickers. A filter like `muscleGroup=chst` returns a clear `400` with the valid list instead of an empty result that looks like "no workouts".
- **Easy to extend.** A primary or secondary role per exercise can be added later as a column on the join table.
- **Still config-driven.** The groups are still defined in `config/exercises.json` and synced at startup, so adding a group needs no code change or migration. A Postgres enum array would have needed one.

Claude agreed and wrote up the three options (text array, lookup plus join table, enum array) in [0003](docs/engineering/0003-muscle-groups.md), with the lookup and join table as the decision.

### A separate `(entry_id)` index on `workout_sets`

**What the AI suggested.** The spec Claude drafted listed a separate `(entry_id)` index for loading the sets of a history page.

**Why I rejected it.** The `UNIQUE (entry_id, set_number)` index already serves that lookup and returns the sets in order. A second index would only add write cost to every logged set. I asked for it to be removed from the schema, the migration and every doc, not just from the code.

## Prompting strategy

- **Docs are the context.** The approved design spec, the implementation plan and the engineering docs live in the repository and are what Claude works from. Decisions are written down once and referenced, not re-explained in every prompt.
- **Rules files.** The repository's own `CLAUDE.md` lists the source-of-truth docs, the settled design decisions and the project conventions, so every new session starts from them. A global `CLAUDE.md` sets the workflow for every task: requirements → plan → implementation → verification → wrap-up, with an approval gate between each step. Persistent memory files hold project rules: the commit message format (`[Type] Short summary`), no AI attribution lines in commits, and docs written as for a real product.
- **Options with a recommendation, then I decide.** For every open design point Claude gives concrete options, the trade-offs and a recommended default, often as structured multiple-choice questions. I pick, change or reject. When an answer is unclear I ask for an explanation before deciding ("why do we need to store `performedAt`?").
- **Challenge the output.** I question proposals instead of accepting the first one ("how about `timestamptz` for every date?", "should muscle groups be a separate table?"). Both changed the design for the better.
- **Decisions become engineering docs.** Each significant decision is written to `docs/engineering/` with the problem, exactly the three best options with pros and cons, the decision and its consequences. Then the spec and plan are updated to match, so they never disagree.
- **Small, task-sized prompts.** Work goes one plan task or one decision at a time, never "build the whole service". Each task has its own tests and verification and ends with a proposed commit that I approve.
- **Verification before "done".** Claude must run the checks and show the output before claiming something works. After bulk doc edits, it searches the docs for leftover references to the old design.
- **A test must be seen failing.** For a bug fix, Claude shows the test failing without the fix before it counts as a regression test (see example 3).
- **Check the running service, not only the tests.** Each task ends with curl against the built app or a clean `docker compose up`, because tests can share the plan's wrong assumptions (see example 4).
- **Numbers and facts come from tool output.** Benchmark figures, versions and query plans in docs are copied from what the scripts and the database printed, never written from memory. Every claim in a doc is checked against that output before the doc is called done.
- **One plan task per approval.** Implementation runs one plan task at a time: Claude reports what changed and how it was verified, and I approve the commit before the next task starts. A deviation from the plan is explained and agreed before it is made.
- **Nothing outward without approval.** Commits and pushes happen only when I ask. Claude proposes the message, and I review it first.

## Notes

Dated notes added during implementation when AI output needs correcting or a suggestion is rejected.

- 2026-12-19/20: Timezone design moved from a local `DATE` to `timestamptz`-only storage with a per-user timezone (see example 1).
- 2026-12-20: Muscle groups moved from an array attribute to lookup and join tables (see the first rejected suggestion). The catalog test reset was fixed (see example 2).
- 2026-12-20: Asked for an ERD to explain how the tables relate, the AI built a separate web page instead of adding the diagram to the spec. Replaced with a Mermaid ER diagram under the data model in the design spec, where it is versioned with the schema.
- 2026-12-20: A review pass over the AI-written spec, plan and engineering docs found defects in earlier AI output. The plan built the `muscleGroup` validation schemas at module init from a catalog that only synced afterwards, so every muscle group filter would have returned 400. Doc 0001 said "we chose D" where only options A–C exist. The PR response wasn't under `data` like every other endpoint. The day-range SQL `($to + 1)` doesn't run on a text parameter. All were fixed. The same review led to idempotency keys ([0004](docs/engineering/0004-idempotent-logging.md)), local noon for date-only entries, a covering PR index, cursors bound to their filters and a curated `/exercises` list.
- 2026-12-20: The AI-written plan assumed the NestJS 12 CLI generates a CommonJS project with Jest and ESLint. It actually generates an ESM project with Vitest and oxlint, and wires in a hosted telemetry module (`@nestjs/observe`) that sends traces to a third-party service. Caught when scaffolding Task 1. I chose to keep Vitest and oxlint (Jest needs workarounds to load ESM-only Nest packages) and dropped the telemetry module. The spec and plan were updated to match.
- 2026-12-20: Two defects in the AI-written database layer, caught during Task 2 verification rather than by the tests. The history indexes came out as `DESC NULLS LAST` (drizzle-kit's default for `.desc()`), which doesn't match the `NULLS FIRST` that `ORDER BY … DESC` uses, so the planner could skip them; they are now declared `nullsFirst()`. The `pg` pool had no `error` listener, so stopping Postgres while the app ran crashed the process instead of making `/health` return 503. Fixed with a listener that logs and lets the pool reconnect, then checked by stopping and restarting the database under a running app.
- 2026-12-20: The AI-written spec listed a separate `(entry_id)` index on `workout_sets` for loading a history page's sets, although the `UNIQUE (entry_id, set_number)` index already serves that query and keeps the sets in order. The extra index only cost write time on every logged set. It was removed from the schema, the migration and the spec.
- 2026-12-20: Two gaps in the validation helpers the AI specified in the plan, caught by checking edge cases before writing Task 5. The timezone check used only `Intl.DateTimeFormat`, which accepts raw offsets like `+07:00`; Postgres reads that string in `AT TIME ZONE` as UTC-7, so such a user's days would have been shifted by 14 hours. Offsets are now rejected, matching the spec's "IANA name" rule. The UTC timestamp regex allowed `T24:00:00Z`, which `Date.parse` turns into the next midnight; it now accepts only real clock values. Both have tests.
- 2026-12-20: The exception filter built from the plan passed its unit tests but was wrong against the running app. The plan assumed body parser errors reach the filter raw; Nest's Express adapter wraps them in an `HttpException`, so malformed JSON came back with the parser's own message ("Unexpected end of JSON input") instead of "Malformed JSON body". Those responses also had `requestId: null`, because the body parser runs before the logger assigns the id. Fixed by reading the wrapped `cause`, assigning the request id in middleware ahead of the body parser, and adding the wrapped form to the tests. Checked with curl against the built app.
- 2026-12-20: The plan had `createTestApp` hand the test container's `DATABASE_URL` to `AppModule` when building the app. That can't work: `ConfigModule.forRoot` validates the environment as soon as `AppModule` is imported, so every e2e test failed at import with "DATABASE_URL: expected string". Fixed with a Vitest setup file that sets the variable before each test file's imports.
- 2026-12-20: The plan's design for creating exercises on the fly could deadlock. Two requests adding the same new exercises in opposite orders could each lock one row and wait for the other's. The first regression test written for it passed even without the fix, because a single burst of requests rarely hits the timing window, so it proved nothing. A heavier stress run confirmed the bug: without sorting, 6 of 120 concurrent requests failed with a deadlock (500). The fix inserts names in sorted order. The test was rewritten to that heavier form and checked to fail without the fix and pass with it.
- 2026-12-20: The first draft of `docs/performance.md` had three factual errors in AI-written prose around correct benchmark numbers: the wrong PostgreSQL version (17.7, not 17.12), a claim that `muscleGroup=chest` also matched Push-Up, Chest Fly and Dip (they are in the catalog but not in the seeded data), and "a few dozen index rows per page" where the plans show about 110–125. All three were caught by checking each claim against the container and the `EXPLAIN` output before calling the doc done. Benchmark numbers now come only from the script's own output.
- 2026-12-20: The spec the AI drafted stored replayed responses as `jsonb`, and the e2e test only compared parsed bodies, so it passed. Capturing real responses for the README showed a replay sends the same data with object keys in a different order, because `jsonb` re-sorts keys. A client that compares raw bodies or hashes them would see two different responses. The column is now `json` (migration `0002`), and the test compares the raw response text. It was checked to fail on `jsonb` first.
- 2026-12-20: The AI-written k6 request helper built the `x-request-id` header from `__ITER`, which k6 doesn't define in `setup()`. Every profile crashed before sending traffic. `k6 inspect` passed, so this only showed up in a real run against a closed port. The helper now counts requests per VU. In the same task, the running compose image turned out to predate the replay-as-`json` fix. A smoke test against it could have failed the byte-identical replay check for a reason unrelated to the load test, so the image was rebuilt from `HEAD` before any results were taken. Reviewing the finished diff found one more defect. On a fresh database, the 100-entry starting histories that `setup()` logs shared the `POST /users/:userId/workouts` route tag with the scenario's session logs, which would have skewed that route's latency figures. The published `load` run wasn't affected, because its clients already existed. Setup requests now use their own route name, and a run with two new clients confirmed the split.
- 2026-12-20: While checking the CI smoke job locally, the AI ran `docker compose up --build`, then `docker compose down -v`, without first checking whether a compose stack was already running. One was. The `down -v` stopped it and deleted the `postgres-data` volume, so the local seed data was lost. The CI job itself is safe, because it runs on a fresh runner. Local checks of compose steps now run under their own project name (`docker compose -p <scratch>`), so they never touch the development stack.
