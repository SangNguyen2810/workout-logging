# 0006: Database timeouts and answering 503 when the database is unavailable

- **Status:** Accepted
- **Date:** 2026-12-22
- **Related:** [`src/database/database.module.ts`](../../src/database/database.module.ts), [`src/database/pg-errors.ts`](../../src/database/pg-errors.ts), [`src/common/all-exceptions.filter.ts`](../../src/common/all-exceptions.filter.ts), README "Configuration", "Errors" and "Timeouts"

## Context

Every request reads or writes PostgreSQL through one `pg` pool. The pool was created with only `DATABASE_URL`, so it had no limits:

- A slow query, or one waiting on a lock, ran until it finished.
- When all connections were busy, a request waited for a free one indefinitely.
- A database that froze or dropped off the network left an in-flight query waiting forever, holding its connection. Each such request pinned one of the pool's connections until none were left.
- When the database was down, normal requests answered `500 INTERNAL_ERROR` and were logged as unhandled errors. Only `/health` said `503`.

A coach browsing history during a database failover saw requests hang, then fail as server errors, and load balancers couldn't tell an overloaded service from a broken one.

Measured latency is low (history p95 under 3 ms at 50,000 entries, HTTP read p95 under 6 ms under load), so a limit in seconds leaves plenty of room for real work.

Retrying failed queries inside the service was left out: requests are short, the logging transaction is all or nothing, and the client already has `Idempotency-Key` to retry a log safely.

## Options

### O1. Pool and session timeouts, mapped to `503`

Configure the pool: a maximum size, a limit on waiting for a connection, PostgreSQL's `statement_timeout` and `idle_in_transaction_session_timeout` on every connection, and a client-side `query_timeout` a little longer than the statement timeout. The exception filter recognizes the resulting errors, and the other signs of an unreachable database, and answers `503 SERVICE_UNAVAILABLE` with `Retry-After`.

#### O1 pros

- Every database wait has a limit, whatever query or code path caused it, with no change to repositories or services.
- PostgreSQL cancels a slow query itself, so the work stops on the server too and its locks are released.
- The client-side timeout covers what the server can't: a frozen or partitioned database never answers, so only the client can give up.
- Clients and load balancers get a status that means "retry", and logs separate outages from bugs.

#### O1 cons

- One statement timeout for every query. A legitimately long query, such as a maintenance script, has to turn it off (the seed and bench scripts do).
- pg and pg-pool raise some timeout errors with no code, only a message, so recognizing them depends on the driver's wording. Tests pin that wording against the real driver.

### O2. Per-request timeouts in the application

Wrap each request in a deadline (an interceptor with `AbortController` or `Promise.race`) and answer `503` when it passes.

#### O2 pros

- Covers time spent outside the database too.
- The deadline could differ per route.

#### O2 cons

- Abandoning a promise doesn't stop the query. It keeps running on the server and keeps its connection, so a slow database still runs out of connections.
- A deadline that fires inside the logging transaction leaves the outcome unknown to the code that gave up.
- Stopping the query on the server would need a cancel request sent over a second connection for every expired deadline.

### O3. Leave it to the infrastructure

Rely on a proxy or pooler in front of the database (PgBouncer's `query_timeout`, a load balancer's idle timeout) and on the platform restarting stuck instances.

#### O3 pros

- No code in the service.
- One place to set limits for every service that shares the database.

#### O3 cons

- None of that infrastructure exists here, and the local and compose setups would still hang.
- The service still answers `500`, or nothing, when the database is unavailable, so clients can't tell an outage from a bug.
- Ties the service's behaviour to settings outside the repository.

## Decision

**O1: limit every database wait with pool and session timeouts, and answer `503` with `Retry-After: 5` whenever the database is unavailable.**

| Setting | Env var | Default | Sets |
| --- | --- | ---: | --- |
| Pool size | `DB_POOL_MAX` | 10 | `max` |
| Statement timeout | `DB_STATEMENT_TIMEOUT_MS` | 5000 | PostgreSQL `statement_timeout`, on every connection |
| Connection timeout | `DB_CONNECTION_TIMEOUT_MS` | 3000 | `connectionTimeoutMillis`: waiting for a free connection, or for a new one to open |
| Idle in transaction | `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | 10000 | PostgreSQL `idle_in_transaction_session_timeout` |
| Query timeout (client) | none, derived | statement timeout + 1 s | `query_timeout`: the client stops waiting for an answer |

- The three timeouts accept `0` to turn them off, and at most 10 minutes. With the statement timeout off, the client-side query timeout is off too. Invalid values stop the service at startup, naming the key.
- The client-side query timeout is 1 second longer than the statement timeout, so when PostgreSQL can answer, it cancels the query first and frees its locks. The client gives up only when the database can't answer at all.
- These count as "database unavailable" and get `503`: SQLSTATEs `57014` (statement timeout), `57P01`–`57P03` (shutting down, starting up), `53300` (too many connections), `25P03` (idle in transaction too long) and class `08` (connection errors); socket errors such as `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT` and `ENOTFOUND`; and pg's and pg-pool's timeout errors. Every other database error stays `500`.
- A `503` is logged once at `error` as `database_unavailable`, with the request id and the SQLSTATE or socket code. The client gets a fixed message, never driver text.
- Migrations use their own client and have no timeout. The seed and bench scripts run with the statement timeout off unless it is set.

## Consequences

- No request waits on the database for longer than about the query timeout (6 s by default), even when the database is frozen. Requests that need a new connection fail after the connection timeout (3 s).
- A logging request that times out is rolled back like any failed transaction, so a client can retry it with the same `Idempotency-Key`.
- When the pool is full, waiting requests get `503` after 3 s instead of queueing without end. That sheds load during a spike, at the cost of failing requests that might have succeeded a little later.
- Any future query that legitimately needs more than 5 s needs its own `SET LOCAL statement_timeout` in its transaction, or a separate connection.

## Revisit when

- Several instances share the database: size `DB_POOL_MAX` so that instances × pool size stays under PostgreSQL's `max_connections`, or put PgBouncer in front (O3 as well as O1).
- A route needs a different limit from the rest: set `statement_timeout` per transaction for that route.
- Clients get an SDK that retries on `503`: tune `Retry-After` to the observed recovery time.
