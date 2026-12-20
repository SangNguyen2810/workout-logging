# 0001: How we store and accept dates and times

- **Status:** Accepted (amended 2026-12-20: clients with only a day send local noon)
- **Date:** 2026-12-19
- **Related:** [API design spec](../superpowers/specs/2026-12-17-workout-logging-api-design.md) §5 and §6.2

## Context

Clients log workouts for a day ("I trained legs on Monday"). Those days drive every read feature:

- History filtered by date range.
- Personal records, each reported with the date it was set.
- "This month vs last month" comparisons.

Clients can be in any timezone. When this decision was made the service had no users table, so it didn't know a client's timezone. The question is what clients send and what we store, so that a workout logged for Monday always counts as Monday.

There are two kinds of time value in the system:

1. **Domain times:** when a workout was performed, and the local day that falls on.
2. **Audit timestamps:** when a row was written (`created_at`).

A plain UTC timestamp with no timezone anywhere is not an option: `2026-12-16T23:00:00Z` is Wednesday 06:00 in Ho Chi Minh but Tuesday 23:00 in London, so the server could not tell which day a workout belongs to.

## Options

### A. Local calendar date (`DATE`)

The client sends its own local day, `"date": "2026-12-17"`. We store it as a Postgres `DATE`, with no time and no timezone.

#### A pros

- Simple: one field, one column, no conversion.
- Always the right day. The client is the only party that knows its local day, and it sends exactly that.
- Range filters, monthly buckets and PR dates are plain date comparisons. Indexes stay narrow.
- No DST or offset edge cases on the server.

#### A cons

- Time of day is lost, so sessions within one day can't be ordered (we order by `id`) and we can't show "logged at 06:02".
- Two workouts are not comparable as instants across timezones. We don't need that today.
- "Today", used for default comparison periods and the "date not after tomorrow" check, still has to come from somewhere. We use the server-wide `APP_TIMEZONE`.

### B. Timestamp with offset (`timestamptz` plus a derived `DATE`)

The client sends `"performedAt": "2026-12-17T06:00:00+07:00"`. A value with no offset is rejected. We store `performed_at timestamptz` (UTC internally) and take `performed_on DATE` from the local part of the input. Queries and indexes keep using `performed_on`.

#### B pros

- Keeps the exact instant and the correct local day.
- Supports ordering within a day and showing the time of day.
- Leaves room for later features like rest-day or training-time analytics.

#### B cons

- Two columns that must always agree. Every write path has to derive the day the same way.
- Stricter input parsing: offsets, how to treat `Z`, malformed ISO strings, fractional seconds.
- More validation edge cases and more tests, for data no current feature reads.
- Clients have to send a full timestamp even when the user only picked a day in a date picker.

### C. UTC timestamp plus a stored per-user timezone

A new `users` table holds each client's timezone:

```sql
users (
  id        text PRIMARY KEY,                               -- same format as user_id today
  timezone  text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',       -- IANA name, validated in app
  created_at timestamptz NOT NULL DEFAULT now()
)
```

The client sends every instant in UTC, `"performedAt": "2026-12-16T23:00:00Z"`. On write, the server loads the user's timezone and stores both:

- `performed_at timestamptz`: the instant, as sent.
- `performed_on DATE`: the local day in the user's timezone at write time, here `2026-12-17` for `Asia/Ho_Chi_Minh`.

Queries and indexes keep using `performed_on`. Date filters (`from`, `to`) stay local `YYYY-MM-DD` days in the user's timezone. "Today", used for default comparison periods and the "not after tomorrow" check, is computed per user from their timezone instead of from `APP_TIMEZONE`.

#### C pros

- One wire format: every timestamp the API accepts is UTC, with no offsets to parse.
- Keeps the exact instant, so sessions can be ordered within a day and the time of day can be shown.
- Fixes the server-wide "today" problem. Each client's default periods and date checks follow their own timezone.
- The timezone is stored once instead of sent on every request, and other features (reminders, weekly summaries) can reuse it.
- `NOT NULL` with a default means every user always has a timezone, so no code path has to handle a missing one.

#### C cons

- **The default can be silently wrong.** A user outside Vietnam who never sets a timezone gets `Asia/Ho_Chi_Minh` days with no error. Their late-evening or early-morning workouts land on the wrong day. A wrong default is worse than a missing value because nothing flags it.
- **The device and the stored timezone can disagree.** A client who travels, or whose profile is out of date, sends a UTC instant from one timezone that is converted with another, which shifts the day. Option A never has this problem because the device sends the day it shows.
- **Date pickers get harder.** When a user picks "Monday" with no time, the client has to invent a time and convert it to UTC. The server then converts back. This only round-trips if both sides use the same timezone.
- **Changing a timezone raises a question about old data.** Either keep the stored `performed_on` values (the day as the user saw it then, our recommendation) or recompute them (a backfill job, and PR dates move). Either rule has to be decided and documented.
- **A new table and endpoints.** User rows have to be created (for example, upserted with the default on first write), plus an endpoint to read and update the timezone. Every write also needs a timezone lookup. It's cheap and cacheable, but it's another dependency.
- Two columns that must agree, as in option B.

## Decision

**Option C: clients send UTC instants, and each user's timezone lives in the `users` table.** How the instant is stored is decided in [0002](0002-performed-at.md): only `performed_at timestamptz` is stored, and the local day is computed on read. There is no stored `performed_on` column, so option C's "two columns that must agree" con doesn't apply.

- `users.timezone` is an IANA name, `NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'`, validated in the app and set through `POST /users` and `PATCH /users/:userId`.
- Every stored time is a `timestamptz`: `performed_at`, `created_at` and `updated_at`. Postgres stores them as UTC.
- Instants on the wire are strict UTC ISO 8601 strings ending in `Z`. Offsets are rejected.
- Day-based inputs stay local days. The `from`, `to`, `compareFrom` and `compareTo` filters are `YYYY-MM-DD` in the user's timezone.
- "Today" and month bounds come from the injected `Clock` and the user's timezone. There is no server-wide `APP_TIMEZONE`.
- In code, a local day is a `YYYY-MM-DD` string. Date arithmetic on days parses them as UTC midnight (`Date.UTC(y, m - 1, d)`), so the server's own timezone can never move a day.

We chose C because it fixes "today" per user, keeps the exact time of each workout, and stores the timezone once instead of on every request. Users rarely change timezone. When they do, history follows the new timezone with no migration (see 0002).

## Consequences

- **A `users` table and API.** Users must be created before they log workouts. Logging, history and PR requests for an unknown user return `404`.
- **The default timezone can be silently wrong** for users outside Vietnam who never set one. Clients should set the timezone from the device when creating the user.
- **Device and profile timezones can disagree** for travelling users. The stored timezone decides which day a workout counts for.
- **Clients with only a day** (a date picker) send local noon of that day converted to UTC with the user's timezone. Noon rather than midnight keeps the day unchanged if the user later moves to a timezone up to 12 hours away; with midnight, any move west would shift it to the previous day.

## Revisit when

- Users expect past workouts to keep their original day after changing timezone. Then store the timezone per entry (0002, S3).
- Clients commonly travel and log in a timezone other than their profile's. Then consider having clients update the profile timezone from the device automatically.
