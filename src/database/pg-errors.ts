/** Postgres SQLSTATE of a failed query. Drizzle wraps the driver error in `cause`. */
export function pgErrorCode(error: unknown): string | undefined {
  const cause = error instanceof Error && error.cause ? error.cause : error;
  const code = (cause as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
}

export const UNIQUE_VIOLATION = '23505';
export const CHARACTER_NOT_IN_REPERTOIRE = '22021';
export const UNTRANSLATABLE_CHARACTER = '22P05';

/** SQLSTATEs that mean the database can't serve the query right now, not that the query is wrong. */
const UNAVAILABLE_SQLSTATES = new Set([
  '57014', // query_canceled: statement_timeout
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now: starting up or shutting down
  '53300', // too_many_connections
  '25P03', // idle_in_transaction_session_timeout
]);

/** Socket errors from Node when the database host can't be reached. */
const UNAVAILABLE_SYSTEM_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

/**
 * Errors pg and pg-pool raise without a code. Pinned by tests against the driver's wording:
 * no free connection in time, a new connection that didn't open in time, a connection lost
 * mid-query, and a query the server never answered (client-side `query_timeout`).
 */
const UNAVAILABLE_DRIVER_MESSAGES = [
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
  'Connection terminated unexpectedly',
  'Query read timeout',
];

/** The error, its `cause` chain and the errors of an AggregateError, a few levels deep. */
function* errorChain(error: unknown, depth = 0): Generator<unknown> {
  if (error == null || depth > 5) return;
  yield error;
  if (error instanceof AggregateError)
    for (const inner of error.errors) yield* errorChain(inner, depth + 1);
  if (error instanceof Error && error.cause !== undefined)
    yield* errorChain(error.cause, depth + 1);
}

/**
 * True when a failure means the database is unreachable, overloaded or timed out: a temporary state
 * the client should retry, answered with `503` rather than `500`.
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  for (const e of errorChain(error)) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') {
      if (UNAVAILABLE_SQLSTATES.has(code)) return true;
      if (code.startsWith('08')) return true; // connection_exception class
      if (UNAVAILABLE_SYSTEM_CODES.has(code)) return true;
    }
    if (e instanceof Error && UNAVAILABLE_DRIVER_MESSAGES.includes(e.message))
      return true;
  }
  return false;
}

/** The SQLSTATE or system code behind a database failure, for logs. */
export function databaseErrorCode(error: unknown): string | null {
  for (const e of errorChain(error)) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return null;
}
