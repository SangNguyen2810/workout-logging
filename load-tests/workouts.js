import { fail } from 'k6';
import exec from 'k6/execution';
import { checkData, checkError, get, post, query, BASE_URL } from './lib/api.js';
import {
  historyBody,
  historyFilter,
  pick,
  prQuery,
  randInt,
  sessionBody,
} from './lib/data.js';

// Load test for the workout logging service: coaches browsing history and records, clients
// logging sessions, and clients retrying a log with the same Idempotency-Key, all at once.
//
//   k6 run load-tests/workouts.js                     # smoke: about 1 VU per scenario for 30s
//   k6 run -e PROFILE=load load-tests/workouts.js     # 40 iterations/s held for 3 minutes
//   k6 run -e PROFILE=stress load-tests/workouts.js   # ramps to 320 iterations/s, reports only
//
// Environment: BASE_URL (http://localhost:3000), PROFILE (smoke | load | stress), SCALE (multiplies
// every rate, default 1), CLIENTS (load-test clients to create, default 20), BENCH_USER (seeded
// client that receives half the reads when it exists, default bench-user).
//
// Rates are iterations per second across all scenarios, split 70/25/5. A coach iteration sends
// 2–4 requests and a retry iteration sends 3, so requests per second run at about 2.4 times the
// rate.

const PROFILE = (__ENV.PROFILE || 'smoke').toLowerCase();
const SCALE = Number(__ENV.SCALE || 1);
const CLIENTS = Number(__ENV.CLIENTS || 20);
const BENCH_USER = __ENV.BENCH_USER || 'bench-user';

if (!(SCALE > 0)) throw new Error(`SCALE must be a positive number, got "${__ENV.SCALE}"`);
if (!Number.isInteger(CLIENTS) || CLIENTS < 1) {
  throw new Error(`CLIENTS must be a whole number of at least 1, got "${__ENV.CLIENTS}"`);
}

const MIX = { coach_reads: 0.7, client_logs: 0.25, retries: 0.05 };
const EXEC = { coach_reads: 'coachReads', client_logs: 'clientLogs', retries: 'retries' };
const TIMEZONES = ['Asia/Ho_Chi_Minh', 'America/New_York', 'Europe/London', 'Australia/Sydney'];

/** Iterations per minute for one scenario, so a 5% share of a small rate stays above zero. */
function perMinute(totalPerSecond, scenario) {
  return Math.max(1, Math.round(totalPerSecond * SCALE * MIX[scenario] * 60));
}

/** Ramping arrival rate through `stages` of [duration, total iterations per second]. */
function ramping(stages, maxVUs) {
  return Object.fromEntries(
    Object.keys(MIX).map((name) => [
      name,
      {
        executor: 'ramping-arrival-rate',
        exec: EXEC[name],
        startRate: 0,
        timeUnit: '1m',
        preAllocatedVUs: Math.ceil(maxVUs * MIX[name] * 0.5) + 1,
        maxVUs: Math.ceil(maxVUs * MIX[name]) + 2,
        stages: stages.map(([duration, rate]) => ({
          duration,
          target: rate === 0 ? 0 : perMinute(rate, name),
        })),
      },
    ]),
  );
}

const PROFILES = {
  smoke: () =>
    Object.fromEntries(
      Object.keys(MIX).map((name) => [
        name,
        {
          executor: 'constant-arrival-rate',
          exec: EXEC[name],
          rate: perMinute(3, name),
          timeUnit: '1m',
          duration: '30s',
          preAllocatedVUs: 1,
          maxVUs: 2,
        },
      ]),
    ),
  load: () =>
    ramping(
      [
        ['1m', 40],
        ['3m', 40],
        ['30s', 0],
      ],
      120,
    ),
  stress: () =>
    ramping(
      [
        ['1m', 40],
        ['1m', 80],
        ['1m', 80],
        ['1m', 160],
        ['1m', 160],
        ['1m', 320],
        ['1m', 320],
        ['30s', 0],
      ],
      600,
    ),
};

if (!PROFILES[PROFILE]) {
  throw new Error(`Unknown PROFILE "${PROFILE}"; use ${Object.keys(PROFILES).join(', ')}`);
}

// An empty list still makes k6 report the tagged sub-metric in the summary.
const REPORTED = {
  'http_req_duration{kind:read}': [],
  'http_req_duration{kind:write}': [],
  'http_req_duration{name:GET /users/:userId/workouts}': [],
  'http_req_duration{name:GET /users/:userId/personal-records}': [],
  'http_req_duration{name:POST /users/:userId/workouts}': [],
  'checks{scenario:coach_reads}': [],
  'checks{scenario:client_logs}': [],
  'checks{scenario:retries}': [],
};

const THRESHOLDS = {
  smoke: {
    ...REPORTED,
    checks: ['rate==1'],
    http_req_failed: ['rate==0'],
  },
  load: {
    ...REPORTED,
    checks: ['rate>0.99'],
    http_req_failed: ['rate<0.01'],
    'http_req_duration{kind:read}': ['p(95)<200'],
    'http_req_duration{kind:write}': ['p(95)<300'],
  },
  // Stress looks for the ceiling: it reports latency, errors and dropped iterations, never fails.
  stress: REPORTED,
};

export const options = {
  scenarios: PROFILES[PROFILE](),
  thresholds: THRESHOLDS[PROFILE],
  setupTimeout: '3m',
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const WORKOUTS = 'POST /users/:userId/workouts';

/**
 * Creates the load-test clients and logs a 90-day starting history for each new one. A client
 * that already exists (409, from an earlier run) keeps the history it has.
 */
export function setup() {
  const health = get('/health', { name: 'GET /health', kind: 'setup' });
  if (health.status !== 200) {
    fail(`Service is not healthy at ${BASE_URL} (status ${health.status})`);
  }

  const clients = [];
  for (let i = 1; i <= CLIENTS; i++) {
    const id = `load-client-${i}`;
    const created = post(
      '/users',
      { id, name: `Load client ${i}`, timezone: TIMEZONES[i % TIMEZONES.length] },
      { name: 'POST /users', kind: 'setup', expected: [201, 409] },
    );
    if (created.status === 201) {
      // Its own route name, so these 100-entry requests stay out of the POST route's numbers.
      const logged = post(`/users/${id}/workouts`, historyBody(100, 90), {
        name: `${WORKOUTS} (starting history)`,
        kind: 'setup',
      });
      if (logged.status !== 201) {
        fail(`Could not log history for ${id}: ${logged.status} ${logged.body}`);
      }
    } else if (created.status !== 409) {
      fail(`Could not create ${id}: ${created.status} ${created.body}`);
    }
    clients.push(id);
  }

  const bench = get(`/users/${BENCH_USER}`, {
    name: 'GET /users/:userId',
    kind: 'setup',
    expected: [200, 404],
  });
  const benchUser = bench.status === 200 ? BENCH_USER : null;
  console.log(
    `Profile ${PROFILE} against ${BASE_URL}: ${clients.length} clients` +
      (benchUser ? `, half the reads go to ${benchUser}` : `, ${BENCH_USER} not found`),
  );
  return { clients, benchUser };
}

function reader(data) {
  return data.benchUser && Math.random() < 0.5 ? data.benchUser : pick(data.clients);
}

function idempotencyKey() {
  return `k6-${exec.scenario.name}-${exec.vu.idInTest}-${exec.scenario.iterationInTest}-${Date.now()}`;
}

/** A coach opens a client's history, pages back 0–2 times, then checks a personal record. */
export function coachReads(data) {
  const userId = reader(data);
  const filter = historyFilter();
  const pages = randInt(1, 3);
  let cursor;
  for (let page = 1; page <= pages; page++) {
    const res = get(`/users/${userId}/workouts${query({ ...filter, limit: 20, cursor })}`, {
      name: 'GET /users/:userId/workouts',
      kind: 'read',
    });
    const body = checkData(res, 200, 'history', {
      'data is a list': (b) => Array.isArray(b.data),
      'has pagination': (b) =>
        !!b.pagination &&
        typeof b.pagination.hasMore === 'boolean' &&
        (b.pagination.nextCursor === null) === !b.pagination.hasMore,
    });
    cursor = body && body.pagination ? body.pagination.nextCursor : null;
    if (!cursor) break;
  }

  const res = get(`/users/${userId}/personal-records${query(prQuery())}`, {
    name: 'GET /users/:userId/personal-records',
    kind: 'read',
  });
  checkData(res, 200, 'records', {
    'data is an object': (b) => typeof b.data === 'object' && b.data !== null,
  });
}

/** A client logs the session they just finished. */
export function clientLogs(data) {
  const res = post(`/users/${pick(data.clients)}/workouts`, sessionBody(), {
    name: WORKOUTS,
    kind: 'write',
    headers: { 'Idempotency-Key': idempotencyKey() },
  });
  checkData(res, 201, 'log');
}

/**
 * A client's app retries a log after a lost response, then reuses the key for a different
 * session by mistake: the retry replays the first response, the reuse is a 409.
 */
export function retries(data) {
  const userId = pick(data.clients);
  const key = idempotencyKey();
  const body = sessionBody();
  const opts = { name: WORKOUTS, kind: 'write', headers: { 'Idempotency-Key': key } };

  const first = post(`/users/${userId}/workouts`, body, opts);
  checkData(first, 201, 'retry first');

  const replay = post(`/users/${userId}/workouts`, body, opts);
  checkData(replay, 201, 'retry replay', {
    'marked as replayed': () => replay.headers['Idempotent-Replayed'] === 'true',
    'same response as first': () => replay.body === first.body,
  });

  const reused = post(`/users/${userId}/workouts`, sessionBody(), { ...opts, expected: [409] });
  checkError(reused, 409, 'CONFLICT', 'retry reused key');
}
