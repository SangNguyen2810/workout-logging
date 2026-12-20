# 0002: Recording when a workout happened (`performedAt`)

- **Status:** Accepted (amended 2026-12-20: local noon for clients with only a day, lower bound on `performedAt`)
- **Date:** 2026-12-20
- **Related:** [0001: How we store and accept dates and times](0001-date-time-storage.md), option C

## Context

Under [0001](0001-date-time-storage.md) option C, clients send the moment a workout happened as a UTC timestamp, `"performedAt": "2026-12-16T23:00:00Z"`. Each user has a timezone in the `users` table (`NOT NULL`, default `Asia/Ho_Chi_Minh`).

Every read feature works in **local days**, not instants:

- History is filtered by `from`/`to` days.
- Each PR reports the day it was set.
- "This month vs last month" uses calendar months in the user's timezone.

So we need a way to turn one UTC instant into the day the user saw, store it, query it and keep it correct over time.

## Problems

1. **Instant vs. day.** `2026-12-16T23:00:00Z` is Wednesday 06:00 in Ho Chi Minh but Tuesday 23:00 in London. The day depends on the user's timezone, so the instant alone doesn't tell us the day.
2. **Timezone changes.** A user who moves or fixes a wrong default timezone changes how their instants map to days. We have to decide what happens to the days of workouts already logged.
3. **Fast range queries.** History and PRs filter by local day ranges over 50k+ entries per user. Whatever we store must keep those queries on an index.
4. **Order within a day.** A morning run and an evening lift on the same day should be listed in the order they happened, not the order they were saved.
5. **Bad input.** A wrong phone clock or a typo (a wrong year) should be rejected, not stored as a workout years in the future.
6. **Clients that only have a day.** A date picker gives "Monday" with no time, and the client still has to send an instant.

## Options

### S1. Store the instant and the day computed on write

`workout_entries` gets `performed_at timestamptz` and `performed_on date`. On write, the server computes `performed_on` from `performed_at` and the user's current timezone. Queries filter on `performed_on`.

#### S1 pros

- Range filters are plain date comparisons on `performed_on`, so the queries stay simple.
- A workout's day never changes after it's written: it's the day the user saw at the time, even if they move later.
- `performed_at` is kept, so a migration can recompute days if we ever want to.

#### S1 cons

- Two columns that must always agree. Every write path, backfill and test fixture has to compute the day the same way.
- After a timezone change, old and new workouts use different timezones for their days, and a migration is needed to make them consistent.
- Ordering within a day needs `performed_at` in the sort and in both history indexes, alongside `performed_on`.

### S2. Store only the instant; compute the day on read

`workout_entries` and `workout_sets` store only `performed_at timestamptz`. The day is never stored:

- **Filters:** the server turns local day bounds into UTC instants with the user's current timezone, and compares instants. The bounds are constants, so the index on `(user_id, exercise_id, performed_at)` is used:

  ```sql
  WHERE user_id = $1
    AND performed_at >= ($from::timestamp AT TIME ZONE $tz)       -- local midnight of `from`
    AND performed_at <  (($to::date + 1)::timestamp AT TIME ZONE $tz)   -- local midnight after `to`
  ```

- **Output:** each history row and PR returns `performedAt` (UTC) and `date`, the local day computed with the user's timezone.

#### S2 pros

- One source of truth. Nothing can drift out of sync, and there's no derived column to backfill.
- Timezone changes need no migration: all history is shown in the user's current timezone right away, consistently.
- Order within a day comes for free: `ORDER BY performed_at DESC, id DESC`. The cursor is `(performed_at, id)`.
- Postgres applies timezone and DST rules (`AT TIME ZONE`), so we need no JS timezone library.

#### S2 cons

- The day a workout "belongs to" can change if the user changes timezone. A workout logged at 23:30 in Ho Chi Minh moves to the next day after a switch to Tokyo.
- Every query that deals in days has to convert bounds with the user's timezone, so it needs that timezone first. It's one primary-key lookup per request.
- Grouping by local day (not needed today) would need an expression in SQL rather than a plain column.

### S3. Store the instant and the timezone used at write time

`workout_entries` stores `performed_at timestamptz` and `performed_tz text`, a copy of the user's timezone when the workout was logged. The day is always `performed_at` in that entry's own timezone.

#### S3 pros

- The most accurate history: each workout keeps the day the user saw, even across moves and travel.
- Timezone changes need no migration, and old days don't move.
- The original data is kept in full, so any other view (for example "show everything in my current timezone") can still be computed.

#### S3 cons

- Range filters can't use a single pair of UTC bounds, because each row may have a different timezone. Fast queries need an expression index on the computed local day or a stored day column. The first adds complexity and the second brings back S1's two-column problem.
- One more column per entry (and per set, for PR queries), which is mostly the same value repeated.
- The behavior is harder to explain: two workouts at the same UTC instant can be on different days for the same user.

## Comparison

| Problem | S1: instant + day | S2: instant only | S3: instant + timezone |
| --- | --- | --- | --- |
| 1. Instant vs. day | Day computed once, on write | Day computed on every read | Day computed on read, with the entry's own timezone |
| 2. Timezone changes | Old days kept; migration to make them consistent | All days follow the new timezone; no migration | Old days kept; no migration |
| 3. Fast range queries | Yes, on `performed_on` | Yes, on `performed_at` with computed bounds | Only with an expression index or extra column |
| 4. Order within a day | Needs an extra index column | Built in | Built in |
| Columns to keep in sync | 2 | 1 | 2 (but the timezone never changes) |

## Decision

**S2: store only `performed_at timestamptz`, and compute the day on read from the user's current timezone.**

It solves every problem above with one column and no derived data. The one trade-off, that history follows the user's current timezone, is acceptable because users rarely change timezone. When they do, seeing all their history consistently in the new timezone is a reasonable result, and it needs no migration.

The rest of the decision covers problems 5 and 6:

- **Format:** `performedAt` must be an ISO 8601 UTC timestamp ending in `Z`, for example `2026-12-16T23:00:00Z` or `2026-12-16T23:00:00.123Z`. Offsets like `+07:00` are rejected with `400 VALIDATION_ERROR`.
- **Future limit:** reject `performedAt` more than **5 minutes** after the server's current time. That allows for small phone-clock drift and catches wrong years and broken clocks. Values before `2000-01-01T00:00:00Z` are rejected for the same reason.
- **Clients with only a day:** send local noon of the chosen day, converted to UTC with the user's timezone from `GET /users/:userId`. For a Ho Chi Minh user picking 2026-12-17, that's `2026-12-17T05:00:00Z`. The server computes the same day back, and noon keeps that day even if the user later changes to a timezone up to 12 hours away.
- **All other stored times** (`created_at`, `updated_at`) are `timestamptz` too.
- **Query filters stay local days.** `from`, `to`, `compareFrom` and `compareTo` are `YYYY-MM-DD` in the user's timezone, because they describe a range of days, not moments.

## Consequences

- `performed_on` is removed from `workout_entries` and `workout_sets`, and replaced by `performed_at`. The history indexes become `(user_id, performed_at DESC, id DESC)` and `(user_id, exercise_id, performed_at DESC, id DESC)`. The PR index becomes `(user_id, exercise_id, performed_at)`, with the columns PR queries read in `INCLUDE`, so they are index-only scans.
- The history cursor encodes `(performed_at, id)`, plus a hash of the filters it was made with.
- History and PR responses include both `performedAt` and `date`.
- PR ties go to the earliest `performed_at`, the moment the record was first reached.
- `APP_TIMEZONE` is no longer used for domain logic. "Today" and the month bounds come from the user's timezone.
- Every history and PR request loads the user first, which also gives the `404` for unknown users.

## Revisit when

- Users report that past workouts moved to a different day after changing timezone, and they expect them to stay. Then move to S3.
- A feature needs fast grouping by local day across many users (for example, platform-wide daily stats). Then add a stored day column (S1) for that use.
