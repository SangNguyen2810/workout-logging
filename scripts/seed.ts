import { eq, sql } from 'drizzle-orm';
import { DRIZZLE, type Db } from '../src/database/database.module.js';
import { users, workoutEntries, workoutSets } from '../src/database/schema.js';
import { ExerciseCatalogService } from '../src/exercises/exercise-catalog.service.js';
import { UnitConverter } from '../src/units/unit-converter.js';
import {
  BASE_UNIT,
  UNIT_CODES,
  type Unit,
} from '../src/units/units.registry.js';
import { appContext, args, random } from './cli.js';

// Seeds one client with a long training history, for performance checks.
// npm run seed -- --user=bench-user --entries=50000

const EXERCISES = [
  'Bench Press',
  'Incline Bench Press',
  'Dumbbell Bench Press',
  'Squat',
  'Front Squat',
  'Deadlift',
  'Romanian Deadlift',
  'Overhead Press',
  'Barbell Row',
  'Pull-Up',
  'Lat Pulldown',
  'Barbell Curl',
  'Triceps Pushdown',
  'Leg Press',
  'Hip Thrust',
];
const YEARS = 3;
const BATCH = 1000;
const OTHER_UNIT_SHARE = 0.2;

async function main() {
  const opts = args({ user: 'bench-user', entries: '50000', seed: '42' });
  const total = Number(opts.entries);
  const rand = random(Number(opts.seed));
  const app = await appContext();
  try {
    const db = app.get<Db>(DRIZZLE);
    const catalog = app.get(ExerciseCatalogService);
    const units = app.get(UnitConverter);
    const otherUnit = UNIT_CODES.find((u) => u !== BASE_UNIT) as Unit;

    await db
      .insert(users)
      .values({
        id: opts.user,
        name: 'Benchmark client',
        timezone: 'Asia/Ho_Chi_Minh',
      })
      .onConflictDoUpdate({
        target: users.id,
        set: { timezone: 'Asia/Ho_Chi_Minh' },
      });
    // Idempotent per user: sets go with their entries (ON DELETE CASCADE).
    await db.delete(workoutEntries).where(eq(workoutEntries.userId, opts.user));

    const exercises = await db.transaction((tx) =>
      catalog.resolveOrCreate(tx, EXERCISES),
    );
    const pool = EXERCISES.map((name) => ({
      id: exercises.get(catalog.canonicalName(name))!.id,
      baseKg: 20 + Math.round(rand() * 26) * 5,
    }));

    const end = Date.now();
    const start = end - YEARS * 365 * 24 * 3600 * 1000;
    const started = performance.now();
    let sets = 0;

    for (let done = 0; done < total; done += BATCH) {
      const size = Math.min(BATCH, total - done);
      const batch = Array.from({ length: size }, () => {
        const exercise = pool[Math.floor(rand() * pool.length)];
        const unit = rand() < OTHER_UNIT_SHARE ? otherUnit : BASE_UNIT;
        const setCount = 1 + Math.floor(rand() * 5);
        return {
          exerciseId: exercise.id,
          performedAt: new Date(start + rand() * (end - start)),
          sets: Array.from({ length: setCount }, () => {
            const kg = Math.max(0, exercise.baseKg * (0.6 + rand() * 0.6));
            // Plates: whole 2.5 steps in whichever unit the client trains in.
            const weight = Math.round(units.fromKg(kg, unit) / 2.5) * 2.5;
            return { reps: 1 + Math.floor(rand() * 12), weight, unit };
          }),
        };
      });

      await db.transaction(async (tx) => {
        const ids = (
          await tx
            .insert(workoutEntries)
            .values(
              batch.map((e) => ({
                userId: opts.user,
                exerciseId: e.exerciseId,
                performedAt: e.performedAt,
              })),
            )
            .returning({ id: workoutEntries.id })
        )
          .map((r) => r.id)
          .sort((a, b) => a - b);
        const rows = batch.flatMap((e, i) =>
          e.sets.map((s, j) => ({
            entryId: ids[i],
            setNumber: j + 1,
            reps: s.reps,
            weight: s.weight,
            unit: s.unit,
            weightKg: units.toKg(s.weight, s.unit),
            userId: opts.user,
            exerciseId: e.exerciseId,
            performedAt: e.performedAt,
          })),
        );
        sets += rows.length;
        await tx.insert(workoutSets).values(rows);
      });
      process.stdout.write(`\r${done + size}/${total} entries`);
    }

    // Fresh statistics, and a visibility map so PR queries can be index-only scans.
    await db.execute(sql`VACUUM ANALYZE workout_entries`);
    await db.execute(sql`VACUUM ANALYZE workout_sets`);
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(
      `\nSeeded ${total} entries and ${sets} sets for ${opts.user} in ${seconds}s`,
    );
  } finally {
    await app.close();
  }
}

await main();
