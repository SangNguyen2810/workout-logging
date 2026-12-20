# 0004: Idempotent workout logging

- **Status:** Accepted
- **Date:** 2026-12-20
- **Related:** [API design spec](../superpowers/specs/2026-12-17-workout-logging-api-design.md) §6.5 and §6.7

## Context

Client apps log workouts from phones on gym Wi-Fi and mobile data. A request can reach the server and save, while the response is lost on the way back. The app then retries, or the client taps "Save" twice. Logging is insert-only (§6.7), so each retry saves the same workout again. Duplicates inflate history and volume totals, and coaches see sessions that never happened.

Concurrent writes themselves are already safe: two requests for the same user and exercise insert their own rows and neither is lost. The open question is how the server recognises a request it has already handled.

Rejecting identical entries by content alone (same exercise, same sets, same minute) was left out early. Two identical warm-up entries a minute apart are legitimate, and the server can't tell them from a retry.

## Options

### O1. No server-side deduplication

Document that a retried request creates duplicates, and leave it to clients to avoid retries or to let users delete the extra entries.

#### O1 pros

- Nothing to build, store or test.
- The logging path stays a plain insert.

#### O1 cons

- Every client has to solve the same problem, and a lost response still forces the choice between "maybe lost" and "maybe duplicated".
- Entries can't be deleted yet (a non-goal), so a duplicate is permanent.
- Duplicates distort history and volume.

### O2. `Idempotency-Key` header with stored responses

The client sends a unique key (a UUID) with each logging request and reuses it on retries. The server stores the key per user with a hash of the request body and the response it returned:

```sql
idempotency_keys (
  user_id      text NOT NULL REFERENCES users,
  key          text NOT NULL,
  request_hash text NOT NULL,      -- SHA-256 of the canonical JSON body
  response     json,               -- the 201 body, kept byte for byte
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
)
```

#### O2 pros

- A retry returns exactly the first response, with the same entry ids, so the client can't tell a replay from the original.
- Works for any body, including bulk requests with many entries.
- The header is optional, so existing clients keep working.
- A widely used pattern for payment and order APIs, so client developers know it.

#### O2 cons

- One more table, which grows with every keyed request until keys are purged.
- Concurrent requests with the same key need a defined behavior. Inserting the key row first in the logging transaction handles it: the second insert waits on the primary key until the first transaction ends.
- The key and the body must agree. A key reused with a different body has to be rejected.

### O3. Unique constraint on the workout itself

Add `UNIQUE (user_id, exercise_id, performed_at)` to `workout_entries` and reject or skip a second entry for the same exercise at the same instant.

#### O3 pros

- No new table or header. The database enforces it directly.
- Also catches duplicates from clients that don't send keys.

#### O3 cons

- **It rejects real workouts.** Clients that only have a day send local noon (0002), so two sessions of the same exercise logged from a date picker on one day collide.
- A bulk request that repeats an exercise at one instant fails as a whole.
- A rejected retry gets an error, not the original response, so the client still doesn't learn the ids it saved.

## Decision

**O2: an optional `Idempotency-Key` header on `POST /users/:userId/workouts`, stored per user in `idempotency_keys`.**

- **Key format:** 1–255 visible ASCII characters (`[\x21-\x7E]`). Anything else is `400 VALIDATION_ERROR`, path `idempotency-key`.
- **Scope:** keys are per user. The same key for two users is two different requests.
- **Body hash:** SHA-256 of the validated body as JSON with object keys sorted, so key order doesn't matter and array order does.
- **Flow, in the logging transaction:**
  1. `INSERT INTO idempotency_keys (user_id, key, request_hash) … ON CONFLICT DO NOTHING RETURNING key`.
  2. Row inserted: log the entries as usual, then store the `201` body in `response` before commit.
  3. No row (the key exists): read it. A different `request_hash` is `409 CONFLICT` ("Idempotency-Key was already used with a different request"). The same hash returns the stored body with `201` and the header `Idempotent-Replayed: true`, and nothing is written.
- **Stored as `json`, not `jsonb`:** `jsonb` re-sorts object keys, so a replay would carry the same data in a different order. `json` keeps the text as written, and a replay is byte-for-byte the first response.
- **Concurrency:** a second request with the same key blocks on the primary key until the first transaction ends. If the first committed, the second replays it. If it rolled back, the second goes ahead as a new request.
- **Failures:** a request that fails (validation, unknown user, database error) stores nothing, so the client can retry with the same key.
- **Retention:** keys are kept for now. A scheduled purge of keys older than 24 hours is listed under "at scale".

## Consequences

- One more table and Drizzle schema, included in the test reset.
- The logging transaction gains one insert and one update when a key is sent. Without a key, nothing changes.
- Integration tests cover replay, key reuse with a different body, concurrent requests with one key, and keys scoped per user.
- The README documents the header, the replay header and the `409`.

## Revisit when

- The key table grows enough to matter. Then add the scheduled purge, or partition it by `created_at`.
- Other write endpoints appear (editing or deleting entries). Then move the key handling into a shared interceptor.
