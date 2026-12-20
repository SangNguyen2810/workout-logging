import http from 'k6/http';
import { check } from 'k6';

// HTTP helpers shared by the load-test scenarios.
// Every request is tagged with a route `name` (e.g. "GET /users/:userId/workouts"), so k6 groups
// metrics by route instead of by URL, and thresholds can target one route.

export const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000').replace(
  /\/+$/,
  '',
);

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** `{ a: 1, b: undefined }` → `?a=1`. Undefined and null values are dropped. */
export function query(params) {
  const parts = Object.keys(params || {})
    .filter((k) => params[k] !== undefined && params[k] !== null)
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(params[k])}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

// Counts this VU's requests. __ITER would read better, but it isn't defined in setup().
let sequence = 0;

/**
 * Request options. `kind` (read, write or setup) is a tag the latency thresholds select on.
 * `expected` lists the statuses that count as success for `http_req_failed`, e.g. [201, 409]
 * when a conflict is the expected answer. The request id makes a slow or failed request easy to
 * find in the service logs.
 */
function options({ name, kind, headers, expected }) {
  sequence += 1;
  return {
    headers: {
      ...JSON_HEADERS,
      'x-request-id': `k6-${__VU}-${sequence}-${Date.now()}`,
      ...headers,
    },
    tags: { name, kind },
    responseCallback: http.expectedStatuses(...(expected || [200, 201])),
  };
}

export function get(path, opts) {
  return http.get(`${BASE_URL}${path}`, options(opts));
}

export function post(path, body, opts) {
  return http.post(`${BASE_URL}${path}`, JSON.stringify(body), options(opts));
}

/** Parsed JSON body, or null when the body is empty or not JSON. */
export function json(res) {
  try {
    return res.json();
  } catch {
    return null;
  }
}

/**
 * Checks a success response: the expected status and the `data` envelope.
 * `extra` adds endpoint-specific checks that receive the parsed body.
 * Returns the parsed body, or null when it isn't JSON.
 */
export function checkData(res, status, label, extra) {
  const body = json(res);
  const checks = {
    [`${label}: status ${status}`]: (r) => r.status === status,
    [`${label}: has data`]: () => body !== null && body.data !== undefined,
  };
  for (const [desc, fn] of Object.entries(extra || {})) {
    checks[`${label}: ${desc}`] = () => body !== null && fn(body);
  }
  check(res, checks);
  return body;
}

/** Checks an error response: the expected status and the error `code` (e.g. CONFLICT). */
export function checkError(res, status, code, label) {
  const body = json(res);
  check(res, {
    [`${label}: status ${status}`]: (r) => r.status === status,
    [`${label}: error ${code}`]: () => body !== null && body.error === code,
  });
  return body;
}
