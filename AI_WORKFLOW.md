# AI workflow

How AI tools are used to build the workout logging service: which tools, where AI output was wrong or suboptimal and how it was corrected, which suggestions were rejected, and how prompts are structured.

## Tools

**Claude** (Claude Code in VS Code, Claude Opus model) with the **Superpowers** skill set. Claude works inside the repository: it reads the code and docs, proposes changes, edits files and runs commands. Every design decision, commit and push needs explicit approval first.

**CodeGraph** gives Claude a pre-built index of the code: a local SQLite graph of every symbol, call and file, synced when a session starts and kept up to date by a file watcher. Claude queries it through MCP tools before reading files:

- `codegraph_explore` answers "how does X work" in one call, with the verbatim source of the relevant symbols and the call paths between them (for example, from the history controller through the service to the repository's cursor query).
- `codegraph_node` returns one symbol or file with its callers and callees.
- `codegraph_callers` lists every call site, so the blast radius of a change is known before the edit.

Claude doesn't grep and open files one by one to rebuild context in every session. It starts from the index, and reads files only for details the index doesn't cover (docs, config, SQL migrations).

| Area | How AI is used |
| --- | --- |
| Architecture | Brainstorming the design spec (`docs/superpowers/specs/`), comparing approaches (data model, timezone strategy, muscle group storage), and writing engineering decision records (`docs/engineering/`) with three options each and their pros and cons. |
| Planning | Turning the approved spec into a task-by-task implementation plan (`docs/superpowers/plans/`), with interfaces, test cases and verification steps for each task. |
| Code context | CodeGraph queries before planning, coding or reviewing: which modules a change touches, who calls the function being changed, and how a request flows through the layers. |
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

### 3. The plan assumed an older framework scaffold

**What the AI produced.** The plan expected the NestJS 12 CLI to generate a CommonJS project with Jest and ESLint, as earlier versions did. It actually generates an ESM project with Vitest and oxlint, plus a hosted telemetry module (`@nestjs/observe`) that sends traces to a third-party service.

**How it was corrected.** Caught on the first task, before any feature code. Claude stopped, explained the difference and gave options. I kept Vitest and oxlint, because Jest needs workarounds to load ESM-only Nest packages, and dropped the telemetry module, because the service shouldn't send data to a third party by default. The spec and plan were updated to match.

### 4. Response messages and status codes were scattered as literals

**What the AI produced.** The endpoints were built task by task, and each task wrote its messages and status codes where it needed them. By the end, the API's client-facing text lived in about 15 files:

- `'User not found'` was written twice in the users service.
- Empty-result messages were sometimes a local constant (`NO_WORKOUTS`, `NO_SETS`) and sometimes inline (`'No exercises found'`).
- Field validation messages were spread across the users, workouts and personal-records schemas, the cursor helper and the muscle group filter.
- The error classes and the exception filter mixed `HttpStatus` with bare `400`, `404`, `409` and `413`.
- No route stated its success status; `201` for creates relied on Nest's defaults.

Each piece worked and was tested, but there was no single list of what clients can receive. Keeping the wording consistent, or reviewing it, meant searching the whole codebase.

**How it was corrected.** I asked Claude to audit the project and make sure every API message and status code had a constant. Claude listed every literal first, then asked which scope to cover and how to lay it out. The result:

- `src/common/api-messages.ts` holds `ERROR_CODES` and `MESSAGES`, grouped by area. Messages that include values (unit list, muscle group codes, PR field pairs) are small functions.
- Status numbers use Nest's `HttpStatus` everywhere.
- Every route declares `@HttpCode` explicitly.

The e2e tests kept their literal strings on purpose. They pin the public contract, so an accidental wording change to a constant still fails a test. All unit and e2e tests passed unchanged, which showed the refactor changed no response.

### 5. Error boundaries had gaps that the tests didn't catch

**What the AI produced.** The constants work in item 4 only moved the messages that already existed. It never checked which error paths had no proper handling at all. When I asked for an audit of every error path, Claude probed each validation rule and sent edge-case requests to the real app through the e2e harness. Every gap was in code Claude had written in earlier tasks:

- **NUL in text → 500.** A NUL character (`\u0000`) in an exercise name, a client name, or the history, records or exercise search filters reached Postgres, which can't store NUL in `text`. Five inputs returned `500 Internal server error`.
- **`/health` → 500 when the database was down.** Terminus throws a `503`, but the exception filter had no mapping for `503`. It returned `500`, dropped the "Database unreachable" detail and logged an "Unhandled error". This contradicted the README, which promised the standard health check shape.
- **Client mistakes → 500.** A body in another charset, or with an unknown `Content-Encoding`, returned `500` and was logged as a server failure. The filter only knew two of the body parser's error types.
- **Library text leaked.** A body that failed to decompress returned zlib's own message, `incorrect header check`.
- **A false second error.** A malformed `from` also reported `to must be on or after from`, because the range check compared the raw strings.
- **Invisible names accepted.** An exercise name made only of zero-width spaces passed `.trim().min(1)`, and created an exercise with an invisible name.
- **Generic messages.** About 25 rules returned Zod's wording, such as `Too small: expected string to have >=1 characters`.

Each feature's tests covered the cases listed in the plan. Nobody had asked what else could reach each boundary, so the tests shared the plan's blind spots.

The fix had mistakes of its own, all caught before anything was reported as done:

- The first version of the shared text rule returned "must not be blank" twice for a blank value. The per-rule probe caught it.
- It used `String.prototype.isWellFormed`, which isn't in the project's TypeScript lib. The typecheck caught it, and a regex replaced it.
- Narrowing how the filter recognizes body parser errors broke two existing tests. Detection was widened back to the old signal.
- Claude overwrote the spec's 2026-12-20 revision date while adding the new one. Re-reading the diff caught it.

**How it was corrected.**

- **One text-field rule** (`textField`) for every text input: trimmed, at least one visible character, no control characters or invalid Unicode. Postgres's invalid-text errors are answered with `400` as a backstop.
- **Health check:** `/health` now returns `503` in the Terminus shape.
- **Body parser:** the filter maps every body parser error type: `415 UNSUPPORTED_MEDIA_TYPE` for charset and encoding, `400` for the rest. Framework errors get fixed messages, never their own.
- **Range checks** compare only valid days.
- **Weights** allow at most 1 decimal place. Claude proposed 2; see "Rejected AI suggestions".
- **Every rule** has its own message naming the field.

Each case has a test: unit tests with the exact message for every rule, and e2e tests for NUL on all five inputs, `415`, an undecompressible body and `/health` `503`. The spec, plan, README and `CLAUDE.md` were updated to match. The lesson is now part of the process: before calling a feature's error handling done, probe every boundary with hostile input against the running app, not only the cases the plan lists.

### 6. The database pool had no timeouts, and the first fix missed a frozen database

**What the AI produced.** The plan's database task asked for "a `pg.Pool` from `DATABASE_URL`", and Claude built exactly that: no pool size, no statement timeout, no limit on waiting for a connection. Nothing failed in tests, because the test database is never slow. I asked Claude to review the whole project against the production-readiness and error-handling criteria. It found that a slow query or a full pool left requests waiting without end, and that normal requests answered `500` when the database was down. Only `/health` answered `503`.

**The first fix was incomplete.** Claude's plan relied on PostgreSQL's `statement_timeout`, a connection timeout and an idle-in-transaction timeout, all mapped to `503`. The e2e tests passed: a real lock wait and a real used-up pool both returned `503`. Then the hostile probe against the compose stack paused the PostgreSQL container. The first request sat for 40 seconds until curl gave up, on a connection that was already open. `statement_timeout` is enforced by the server, and a frozen server enforces nothing. Claude stopped, explained the gap and proposed a change to the approved plan before making it.

**A bug in older code turned up on the way.** The seed script needed the statement timeout off. Claude noticed that setting an env default inside `appContext()` would be ignored: `AppModule` validates the environment when it is imported, and ESM hoists static imports. The script's existing `LOG_LEVEL ??= 'warn'`, written by Claude in the seed task, had never taken effect for the same reason.

**How it was corrected.**

- **Pool settings** from validated env vars: `DB_POOL_MAX`, `DB_STATEMENT_TIMEOUT_MS`, `DB_CONNECTION_TIMEOUT_MS`, `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS`. Recorded in [0006](docs/engineering/0006-database-timeouts.md).
- **A client-side `query_timeout`**, 1 s longer than the statement timeout, so a server that can still answer cancels the query first and frees its locks.
- **`503 SERVICE_UNAVAILABLE` with `Retry-After: 5`** for timeouts and an unreachable database. Every other database error stays `500`.
- **The script imports `AppModule` after setting its defaults**, which also fixed the `LOG_LEVEL` default.

pg and pg-pool raise some timeout errors with only a message, so the tests produce those errors from the real driver (a refused port, a socket that never answers, a query past `query_timeout`) rather than copying the wording. The e2e tests were seen failing with `500` without the fix. The re-probe showed `503` in about 6 s on open connections and 3 s on new ones with PostgreSQL paused, `503` at once with it stopped, and recovery on the next request. The lesson: a test environment that is never slow can't show missing timeouts. The failure has to be caused for real, by pausing and stopping the actual database.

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

### Weights with up to 2 decimal places

**What the AI suggested.** While fixing the error boundaries (item 5), Claude added a decimal limit on `weight` and chose 2 decimal places on its own. It reasoned that responses are already rounded to 2 decimals and that 2 places cover 1.25 kg plates. It flagged the choice only in its summary, after the code, tests and docs were written.

**Why I rejected it.** Logged weights don't have two decimal digits in practice. Plates and dumbbells come in steps of 0.5 kg or 2.5 lb or more, so a total like `102.5` is real and `102.25` is a typo or a client bug. I asked for at most 1 decimal place. `102.25` now returns `400` with `weight must have at most 1 decimal place`. The spec, plan, README and tests were updated to match.

## Prompting strategy

Prompting follows the same process for every task, from a one-line fix to a new endpoint. Each stage has a fixed input, a fixed output and an approval gate, so Claude never moves on by itself.

```mermaid
flowchart LR
    C[Standing context] --> R[1. Requirements]
    R -->|criteria approved| D[2. Decide and record]
    D --> P[3. Plan]
    P -->|plan approved| I[4. Implement one task]
    I --> V[5. Verify]
    V -->|fails| I
    V -->|passes| A[6. Report and approve]
    A -->|next task| I
    A --> L[7. Learn]
    L -.->|new rules| C
```

**0. Standing context: set once, used by every prompt.** Decisions are written down once and referenced, not re-explained in each prompt.
- The repository's `CLAUDE.md` lists the source-of-truth docs (design spec, implementation plan, `docs/engineering/`), the settled decisions and the conventions.
- A global `CLAUDE.md` defines this process and its approval gates for every project.
- Persistent memory holds project rules: the commit format (`[Type] Short summary`), no AI attribution lines, and docs written as for a real product.
- CodeGraph holds the code itself, so a session starts with the structure already indexed.

**1. Requirements: nothing vague goes forward.** I give the goal in a sentence or two. Claude gathers context first (the docs, then CodeGraph for the code), then lists every assumption it would otherwise make. For each open point it offers concrete options with the trade-offs and a recommended default, usually as multiple-choice questions. I pick, change or challenge them ("how about `timestamptz` for every date?", "should muscle groups be a separate table?"), and ask for explanations when an answer is unclear ("why do we need to store `performedAt`?"). The stage ends with "Done when…" acceptance criteria that I confirm. Every later stage is checked against them.

**2. Decide and record.** A significant decision becomes an engineering doc in `docs/engineering/`: the problem, exactly the three best options with pros and cons, the decision and its consequences. The spec and plan are then updated to match, so they never disagree.

**3. Plan.** Claude writes the overview (approach, trade-offs, affected files, risks) and then the ordered steps, each with how it will be verified. Work is cut into task-sized pieces, never "build the whole service". Nothing is edited until I approve the plan.

**4. Implement one task.** Claude implements exactly the approved task, test first. For a bug fix, the regression test has to be seen failing without the fix before it counts. If the plan turns out to be wrong, Claude stops and explains the deviation, and I agree to it before it is made.

**5. Verify: evidence, not claims.**
- Claude runs lint, build, unit and integration tests and reads the output before saying anything works.
- Each task also ends with a check against the running service: curl against the built app or a clean `docker compose up`, because tests can share the plan's wrong assumptions.
- Error handling is probed at every boundary with hostile input against the running app (wrong types, missing and repeated fields, NUL and invisible characters, odd charsets and encodings, a failing database), not only the cases the plan lists.
- Numbers in docs (benchmarks, versions, query plans) are copied from tool output, never written from memory.
- After bulk doc edits, Claude searches for leftover references to the old design.
- Each acceptance criterion is marked met, with its evidence, or not met.

**6. Report and approve.** Claude reports what changed and how it was verified, then proposes a commit message. Commits and pushes happen only when I approve them, one task at a time.

**7. Learn: corrections become rules.** When output is wrong, the fix isn't only in the code. The lesson becomes a rule in `CLAUDE.md` or in memory, so the next session starts from it. The cases worth explaining are written up in this file.
