import type { Pool, QueryConfig } from 'pg';
import { PG_POOL } from '../src/database/database.module.js';
import { PersonalRecordsService } from '../src/personal-records/personal-records.service.js';
import { BASE_UNIT } from '../src/units/units.registry.js';
import type { HistoryQuery } from '../src/workouts/workouts.schemas.js';
import { WorkoutsService } from '../src/workouts/workouts.service.js';
import { appContext, args } from './cli.js';

// Times the main read paths through the real services and prints p50/p95 plus EXPLAIN (ANALYZE, BUFFERS)
// of every SQL statement each one sends. Run `npm run seed` first.
// npm run bench -- --user=bench-user --runs=50

type Case = { name: string; run: () => Promise<unknown> };
type Captured = { text: string; values: unknown[] };

function percentile(sorted: number[], p: number): number {
  return sorted[
    Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  ];
}

async function main() {
  const opts = args({ user: 'bench-user', runs: '50', warmup: '5' });
  const app = await appContext();
  try {
    const workouts = app.get(WorkoutsService);
    const prs = app.get(PersonalRecordsService);
    const pool = app.get<Pool>(PG_POOL);

    // Record the statements the services send, to EXPLAIN exactly those.
    let captured: Captured[] | null = null;
    const query = pool.query.bind(pool) as (
      config: QueryConfig | string,
      values?: unknown[],
    ) => Promise<unknown>;
    (pool as unknown as { query: typeof query }).query = (config, values) => {
      if (captured) {
        const text = typeof config === 'string' ? config : config.text;
        captured.push({
          text,
          values:
            (typeof config === 'string' ? values : (config.values ?? values)) ??
            [],
        });
      }
      return query(config, values);
    };

    const history = (q: Partial<HistoryQuery>) =>
      workouts.history(opts.user, { limit: 20, ...q });
    async function cursorForPage(
      q: Partial<HistoryQuery>,
      page: number,
    ): Promise<string> {
      let cursor: string | undefined;
      for (let i = 1; i < page; i++) {
        const res = await history({ ...q, cursor });
        if (!res.pagination.nextCursor)
          throw new Error(`Only ${i} pages for ${JSON.stringify(q)}`);
        cursor = res.pagination.nextCursor;
      }
      return cursor!;
    }

    const range = { from: '2025-06-01', to: '2025-06-30' };
    const cases: Case[] = [
      { name: 'History, page 1', run: () => history({}) },
      {
        name: 'History, page 100',
        run: async () => history({ cursor: await page100({}) }),
      },
      {
        name: 'History, exercise=bench, page 1',
        run: () => history({ exercise: 'bench' }),
      },
      {
        name: 'History, exercise=bench, page 100',
        run: async () =>
          history({
            exercise: 'bench',
            cursor: await page100({ exercise: 'bench' }),
          }),
      },
      {
        name: 'History, muscleGroup=chest, page 1',
        run: () => history({ muscleGroup: 'chest' }),
      },
      {
        name: 'History, muscleGroup=chest, page 100',
        run: async () =>
          history({
            muscleGroup: 'chest',
            cursor: await page100({ muscleGroup: 'chest' }),
          }),
      },
      { name: 'History, one month (from/to)', run: () => history(range) },
      {
        name: 'PRs, default comparison (Bench Press)',
        run: () =>
          prs.get(opts.user, { exercise: 'Bench Press', unit: BASE_UNIT }),
      },
    ];

    // Page-100 cursors are found once, outside the timings.
    const cursors = new Map<string, string>();
    async function page100(q: Partial<HistoryQuery>): Promise<string> {
      const key = JSON.stringify(q);
      if (!cursors.has(key)) cursors.set(key, await cursorForPage(q, 100));
      return cursors.get(key)!;
    }
    for (const q of [{}, { exercise: 'bench' }, { muscleGroup: 'chest' }])
      await page100(q);

    const runs = Number(opts.runs);
    const warmup = Number(opts.warmup);
    const results: { name: string; p50: number; p95: number }[] = [];
    const plans: {
      name: string;
      statements: { text: string; plan: string }[];
    }[] = [];

    for (const c of cases) {
      for (let i = 0; i < warmup; i++) await c.run();
      const times: number[] = [];
      for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        await c.run();
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      results.push({
        name: c.name,
        p50: percentile(times, 50),
        p95: percentile(times, 95),
      });

      captured = [];
      await c.run();
      const statements = captured as Captured[];
      captured = null;
      const explained = [];
      for (const s of statements) {
        const res = (await pool.query(
          `EXPLAIN (ANALYZE, BUFFERS) ${s.text}`,
          s.values,
        )) as unknown as {
          rows: Record<string, string>[];
        };
        explained.push({
          text: s.text,
          plan: res.rows.map((r) => r['QUERY PLAN']).join('\n'),
        });
      }
      plans.push({ name: c.name, statements: explained });
    }

    const counts = (await pool.query(
      `SELECT (SELECT count(*) FROM workout_entries WHERE user_id = $1) AS entries,
              (SELECT count(*) FROM workout_sets WHERE user_id = $1) AS sets`,
      [opts.user],
    )) as unknown as { rows: { entries: string; sets: string }[] };

    console.log(
      `# Benchmark: ${counts.rows[0].entries} entries, ${counts.rows[0].sets} sets for ${opts.user}`,
    );
    console.log(
      `\n${runs} runs per case after ${warmup} warm-ups, timed through the services (all queries of a request).\n`,
    );
    console.log('| Case | p50 (ms) | p95 (ms) |\n|---|---:|---:|');
    for (const r of results)
      console.log(`| ${r.name} | ${r.p50.toFixed(2)} | ${r.p95.toFixed(2)} |`);

    const problems: string[] = [];
    for (const p of plans) {
      for (const s of p.statements) {
        if (/Seq Scan on workout_(entries|sets)/.test(s.plan))
          problems.push(`${p.name}: sequential scan on a workout table`);
        if (
          /FROM "workout_sets"[\s\S]*LIMIT/i.test(s.text) &&
          /"weight_kg"|"volume_kg"|"e1rm_kg"/.test(s.text) &&
          !/Index Only Scan/.test(s.plan)
        )
          problems.push(`${p.name}: PR query is not an index-only scan`);
      }
    }
    for (const r of results)
      if (r.p95 >= 50)
        problems.push(`${r.name}: p95 ${r.p95.toFixed(1)} ms is over 50 ms`);
    console.log(
      `\n## Checks\n\n${problems.length === 0 ? 'Every p95 under 50 ms; no sequential scan on workout tables; PR queries are index-only scans.' : problems.map((p) => `- ${p}`).join('\n')}`,
    );

    console.log('\n## Plans');
    for (const p of plans) {
      console.log(`\n### ${p.name}`);
      for (const s of p.statements)
        console.log(
          `\n\`\`\`sql\n${s.text}\n\`\`\`\n\n\`\`\`\n${s.plan}\n\`\`\``,
        );
    }
  } finally {
    await app.close();
  }
}

await main();
