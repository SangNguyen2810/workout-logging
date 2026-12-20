# Performance at 50,000 entries

How the main read paths behave for one client with a long training history. Reproduce with:

```bash
docker compose up -d
DATABASE_URL=postgres://workouts:workouts@localhost:5432/workouts npm run seed -- --user=bench-user --entries=50000
DATABASE_URL=postgres://workouts:workouts@localhost:5432/workouts npm run bench -- --user=bench-user
```

## Setup

- **Data:** one client (`bench-user`, timezone `Asia/Ho_Chi_Minh`) with 50,000 entries and 149,887 sets: 15 catalog exercises, 1–5 sets per entry, spread over 3 years, 80% of sets in kg and 20% in lb. The seed ends with `VACUUM ANALYZE`.
- **Machine:** Apple M3 Pro (12 cores, 36 GB), PostgreSQL 17.12 in Docker Desktop 29.10 (the compose `postgres` service), the service code on the host with Node 22.18.
- **Method:** each case calls the service directly (`WorkoutsService.history`, `PersonalRecordsService.get`), so a timing covers every query of a request, including loading the user, resolving filters, loading sets and exercises. HTTP and JSON serialization are not included. 50 runs per case after 5 warm-ups. Page-100 cursors are found once, before timing.

## Results

| Case | p50 (ms) | p95 (ms) |
|---|---:|---:|
| History, page 1 | 1.45 | 2.43 |
| History, page 100 | 1.46 | 1.74 |
| History, exercise=bench, page 1 | 1.82 | 2.29 |
| History, exercise=bench, page 100 | 1.64 | 2.34 |
| History, muscleGroup=chest, page 1 | 1.67 | 1.99 |
| History, muscleGroup=chest, page 100 | 1.70 | 2.03 |
| History, one month (from/to) | 1.26 | 2.20 |
| PRs, default comparison (Bench Press) | 3.31 | 4.53 |

Every p95 under 50 ms; no sequential scan on workout tables; PR queries are index-only scans.

Page depth adds no cost: page 100 is as fast as page 1, because the cursor is an index condition rather than an offset. The filters matching several exercises (`exercise=bench` matches Bench Press, Incline Bench Press and Dumbbell Bench Press; `muscleGroup=chest` matches six catalog exercises, the same three of which appear in this data) walk the `(user_id, performed_at DESC, id DESC)` index and filter by exercise. Those three exercises are about a fifth of this client's entries, so a page of 20 reads about 110–125 index rows.

The slowest case is the default PR comparison: nine `LIMIT 1` queries. The three all-time queries read every set of the exercise for this client (about 9,900 index entries) in about 2 ms each, as index-only scans. If all-time PRs ever need to be faster, they can be stored and updated on write (see the README's "What would change at scale").

## Load test over HTTP

The timings above leave out HTTP. The k6 load test in [`load-tests/`](../load-tests/workouts.js) drives the running service over HTTP with coaches and clients working at the same time, so its timings include routing, validation, JSON and the connection pool.

```bash
docker compose up -d
npm run load:test                          # smoke: about 1 VU per scenario for 30 s, every check must pass
npm run load:test -- -e PROFILE=load       # the run below
npm run load:test -- -e PROFILE=stress     # ramps to 320 iterations/s to find the ceiling; reports only
```

The summary is also written to `load-tests/results/summary.json`. `BASE_URL`, `SCALE` (multiplies every rate), `CLIENTS` and `BENCH_USER` are read from the environment.

### Traffic

Three scenarios run at once, each at a fixed arrival rate, so a slower service shows up as higher latency instead of fewer requests:

| Scenario | Share | One iteration |
|---|---:|---|
| Coaches browsing | 70% | History page 1 with one of: no filter, a name search, a muscle group or the last 30 days. Then 0–2 more pages by cursor, then a personal record, with or without a comparison period. |
| Clients logging | 25% | `POST` of a session just finished: 1–3 exercises, 1–5 sets each, with an `Idempotency-Key`. |
| Retries | 5% | The same `POST` twice: the second must be a byte-identical replay with `Idempotent-Replayed: true`. Then the same key with another body, which must be a `409`. |

Before the run, the test creates 20 load-test clients across four timezones, each with 100 entries over the last 90 days. When `bench-user` exists, half of the coach reads go to it and the rest to the load-test clients.

### Results

- **Profile:** `load`, ramping to 40 iterations/s over 1 minute, holding for 3 minutes, then ramping down over 30 s. That is about 96 requests/s at the hold.
- **Machine:** Apple M3 Pro (12 cores, 36 GB). The compose stack ran in Docker Desktop with 12 CPUs and 7.7 GB: the `app` container (`NODE_ENV=production`, Node 22.24) and PostgreSQL 17.12. k6 2.4 ran on the same machine.
- **Data:** `bench-user` with 50,000 entries, plus the 20 load-test clients.

| Threshold | Limit | Result |
|---|---|---|
| Checks passed | > 99% | 100% (73,711 of 73,711) |
| Failed requests | < 1% | 0% (0 of 21,598) |
| Reads, p95 | < 200 ms | 5.83 ms |
| Writes, p95 | < 300 ms | 10.46 ms |

| Route | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) |
|---|---:|---:|---:|---:|
| `GET /users/:userId/workouts` | 3.08 | 5.32 | 8.39 | 30.12 |
| `GET /users/:userId/personal-records` | 4.25 | 6.24 | 8.17 | 19.39 |
| `POST /users/:userId/workouts` | 6.22 | 10.46 | 14.53 | 25.09 |

No iterations were dropped, and at most 3 VUs were busy at once. Over HTTP, a history page takes about 3 ms at p50, against about 1.5 ms for the service call alone in the cases above. The mix of filters differs, so this is only a rough comparison. The difference is routing, validation, JSON and Docker networking. At this rate the service is far below its limit: p95 is about 30 times under the thresholds.

This run doesn't find the ceiling. The `stress` profile does, by watching where p95 climbs or iterations start to drop. One likely first limit is the PostgreSQL pool, which uses the `pg` default of 10 connections because no size is configured. Numbers from a laptop running both k6 and the stack are a baseline for comparing changes, not a capacity figure for production.

## Plans

The plans below are `EXPLAIN (ANALYZE, BUFFERS)` of the exact SQL the services sent, trimmed to the main query of each case. Costs and buffer lines are removed for readability; `npm run bench` prints them in full, along with the user, catalog and set queries.

### History, page 1

```sql
select "id", "exercise_id", "performed_at" from "workout_entries" where "workout_entries"."user_id" = $1 order by "workout_entries"."performed_at" desc, "workout_entries"."id" desc limit $2
```

```
Limit  (actual time=0.013..0.030 rows=21 loops=1)
  ->  Index Scan using workout_entries_user_history_idx on workout_entries  (actual time=0.013..0.028 rows=21 loops=1)
        Index Cond: (user_id = 'bench-user'::text)
Execution Time: 0.036 ms
```

### History, page 100

```sql
select "id", "exercise_id", "performed_at" from "workout_entries" where ("workout_entries"."user_id" = $1 and ("workout_entries"."performed_at", "workout_entries"."id") < ($2::timestamptz, $3::bigint)) order by "workout_entries"."performed_at" desc, "workout_entries"."id" desc limit $4
```

```
Limit  (actual time=0.008..0.018 rows=21 loops=1)
  ->  Index Scan using workout_entries_user_history_idx on workout_entries  (actual time=0.007..0.017 rows=21 loops=1)
        Index Cond: ((user_id = 'bench-user'::text) AND (ROW(performed_at, id) < ROW('2026-11-06 05:24:29.166+00'::timestamp with time zone, '34779'::bigint)))
Execution Time: 0.026 ms
```

### History, exercise=bench, page 1

```sql
select "id", "exercise_id", "performed_at" from "workout_entries" where ("workout_entries"."user_id" = $1 and "workout_entries"."exercise_id" in ($2, $3, $4)) order by "workout_entries"."performed_at" desc, "workout_entries"."id" desc limit $5
```

```
Limit  (actual time=0.048..0.205 rows=21 loops=1)
  ->  Index Scan using workout_entries_user_history_idx on workout_entries  (actual time=0.047..0.202 rows=21 loops=1)
        Index Cond: (user_id = 'bench-user'::text)
        Filter: (exercise_id = ANY ('{1,2,3}'::bigint[]))
        Rows Removed by Filter: 103
Execution Time: 0.252 ms
```

### History, exercise=bench, page 100

```sql
select "id", "exercise_id", "performed_at" from "workout_entries" where ("workout_entries"."user_id" = $1 and "workout_entries"."exercise_id" in ($2, $3, $4) and ("workout_entries"."performed_at", "workout_entries"."id") < ($5::timestamptz, $6::bigint)) order by "workout_entries"."performed_at" desc, "workout_entries"."id" desc limit $7
```

```
Limit  (actual time=0.015..0.041 rows=21 loops=1)
  ->  Index Scan using workout_entries_user_history_idx on workout_entries  (actual time=0.015..0.039 rows=21 loops=1)
        Index Cond: ((user_id = 'bench-user'::text) AND (ROW(performed_at, id) < ROW('2026-05-18 21:18:02.281+00'::timestamp with time zone, '40802'::bigint)))
        Filter: (exercise_id = ANY ('{1,2,3}'::bigint[]))
        Rows Removed by Filter: 91
Execution Time: 0.046 ms
```

### History, muscleGroup=chest, page 1

```sql
select "id", "exercise_id", "performed_at" from "workout_entries" where ("workout_entries"."user_id" = $1 and "workout_entries"."exercise_id" in ($2, $3, $4, $5, $6, $7)) order by "workout_entries"."performed_at" desc, "workout_entries"."id" desc limit $8
```

```
Limit  (actual time=0.012..0.073 rows=21 loops=1)
  ->  Index Scan using workout_entries_user_history_idx on workout_entries  (actual time=0.012..0.072 rows=21 loops=1)
        Index Cond: (user_id = 'bench-user'::text)
        Filter: (exercise_id = ANY ('{6,1,3,5,4,2}'::bigint[]))
        Rows Removed by Filter: 103
Execution Time: 0.078 ms
```

### History, muscleGroup=chest, page 100

```sql
select "id", "exercise_id", "performed_at" from "workout_entries" where ("workout_entries"."user_id" = $1 and "workout_entries"."exercise_id" in ($2, $3, $4, $5, $6, $7) and ("workout_entries"."performed_at", "workout_entries"."id") < ($8::timestamptz, $9::bigint)) order by "workout_entries"."performed_at" desc, "workout_entries"."id" desc limit $10
```

```
Limit  (actual time=0.010..0.037 rows=21 loops=1)
  ->  Index Scan using workout_entries_user_history_idx on workout_entries  (actual time=0.010..0.036 rows=21 loops=1)
        Index Cond: ((user_id = 'bench-user'::text) AND (ROW(performed_at, id) < ROW('2026-05-18 21:18:02.281+00'::timestamp with time zone, '40802'::bigint)))
        Filter: (exercise_id = ANY ('{6,1,3,5,4,2}'::bigint[]))
        Rows Removed by Filter: 91
Execution Time: 0.042 ms
```

### History, one month (from/to)

```sql
select "id", "exercise_id", "performed_at" from "workout_entries" where ("workout_entries"."user_id" = $1 and "workout_entries"."performed_at" >= ($2::timestamp AT TIME ZONE $3) and "workout_entries"."performed_at" < (($4::date + 1)::timestamp AT TIME ZONE $5)) order by "workout_entries"."performed_at" desc, "workout_entries"."id" desc limit $6
```

```
Limit  (actual time=0.013..0.020 rows=21 loops=1)
  ->  Index Scan using workout_entries_user_history_idx on workout_entries  (actual time=0.012..0.018 rows=21 loops=1)
        Index Cond: ((user_id = 'bench-user'::text) AND (performed_at >= '2025-05-31 17:00:00+00'::timestamp with time zone) AND (performed_at < '2025-06-30 17:00:00+00'::timestamp with time zone))
Execution Time: 0.024 ms
```

### PRs, default comparison (Bench Press)

Nine queries: three metrics for all time, this month and last month. Two of them:

Best estimated 1RM, all time:

```sql
select "weight", "unit", "weight_kg", "reps", "performed_at", "e1rm_kg" from "workout_sets" where ("workout_sets"."user_id" = $1 and "workout_sets"."exercise_id" = $2) order by "workout_sets"."e1rm_kg" desc, "workout_sets"."performed_at" asc, "workout_sets"."id" asc limit $3
```

```
Limit  (actual time=1.981..1.981 rows=1 loops=1)
  ->  Sort  (actual time=1.981..1.981 rows=1 loops=1)
        Sort Key: e1rm_kg DESC, performed_at, id
        Sort Method: top-N heapsort  Memory: 25kB
        ->  Index Only Scan using workout_sets_pr_idx on workout_sets  (actual time=0.013..0.870 rows=9920 loops=1)
              Index Cond: ((user_id = 'bench-user'::text) AND (exercise_id = '1'::bigint))
              Heap Fetches: 0
Execution Time: 1.995 ms
```

Best estimated 1RM, one month:

```sql
select "weight", "unit", "weight_kg", "reps", "performed_at", "e1rm_kg" from "workout_sets" where ("workout_sets"."user_id" = $1 and "workout_sets"."exercise_id" = $2 and "workout_sets"."performed_at" >= ($3::timestamp AT TIME ZONE $4) and "workout_sets"."performed_at" < (($5::date + 1)::timestamp AT TIME ZONE $6)) order by "workout_sets"."e1rm_kg" desc, "workout_sets"."performed_at" asc, "workout_sets"."id" asc limit $7
```

```
Limit  (actual time=0.057..0.057 rows=1 loops=1)
  ->  Sort  (actual time=0.057..0.057 rows=1 loops=1)
        Sort Key: e1rm_kg DESC, performed_at, id
        Sort Method: top-N heapsort  Memory: 25kB
        ->  Index Only Scan using workout_sets_pr_idx on workout_sets  (actual time=0.023..0.035 rows=148 loops=1)
              Index Cond: ((user_id = 'bench-user'::text) AND (exercise_id = '1'::bigint) AND (performed_at >= '2026-11-30 17:00:00+00'::timestamp with time zone) AND (performed_at < '2026-12-20 17:00:00+00'::timestamp with time zone))
              Heap Fetches: 0
Execution Time: 0.066 ms
```
