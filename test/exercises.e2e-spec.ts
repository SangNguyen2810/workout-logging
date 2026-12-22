import { count, eq } from 'drizzle-orm';
import request from 'supertest';
import type { CatalogFile } from '../src/exercises/catalog-file.js';
import { loadCatalogFile } from '../src/exercises/catalog-file.js';
import { ExerciseCatalogService } from '../src/exercises/exercise-catalog.service.js';
import { ExercisesRepository } from '../src/exercises/exercises.repository.js';
import { exercises, muscleGroups } from '../src/database/schema.js';
import { createTestApp, server, type TestApp } from './support/app.js';
import { resetDb } from './support/db.js';

const defaultCatalog = loadCatalogFile('config/exercises.json');

describe('exercise catalog', () => {
  let t: TestApp;
  let catalog: ExerciseCatalogService;

  const catalogWith = (file: CatalogFile) =>
    new ExerciseCatalogService(t.app.get(ExercisesRepository), {
      load: () => file,
    });
  const http = () => request(server(t.app));

  beforeAll(async () => {
    t = await createTestApp();
    catalog = t.app.get(ExerciseCatalogService);
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await resetDb(t.db);
    await catalog.sync();
  });

  it('syncs the catalog at startup', async () => {
    const res = await http().get('/exercises?muscleGroup=chest').expect(200);
    expect(res.body.data.map((e: { name: string }) => e.name)).toContain(
      'Bench Press',
    );
    expect(res.body.message).toBeNull();
  });

  it('lists exercises with their muscle group codes, ordered by name', async () => {
    const res = await http().get('/exercises').expect(200);
    const names = res.body.data.map((e: { name: string }) => e.name);
    expect(names).toEqual(
      [...names].sort((a: string, b: string) => a.localeCompare(b)),
    );
    expect(res.body.data).toContainEqual({
      id: expect.any(String),
      name: 'Bench Press',
      muscleGroups: ['chest', 'shoulders', 'triceps'],
    });
  });

  it('lists only catalog exercises, not ones clients typed in', async () => {
    await t.db.transaction((tx) =>
      catalog.resolveOrCreate(tx, ['My Secret Lift']),
    );
    const res = await http().get('/exercises?search=secret').expect(200);
    expect(res.body.data).toEqual([]);
  });

  it('searches by partial name and by alias', async () => {
    const byName = await http().get('/exercises?search=BENCH').expect(200);
    expect(byName.body.data.map((e: { name: string }) => e.name)).toEqual(
      expect.arrayContaining(['Bench Press', 'Incline Bench Press']),
    );
    const byAlias = await http().get('/exercises?search=military').expect(200);
    expect(byAlias.body.data.map((e: { name: string }) => e.name)).toEqual([
      'Overhead Press',
    ]);
  });

  it('combines search and muscle group filters', async () => {
    const res = await http()
      .get('/exercises?search=press&muscleGroup=quads')
      .expect(200);
    expect(res.body.data.map((e: { name: string }) => e.name)).toEqual([
      'Leg Press',
    ]);
  });

  it('treats % and _ in search as literal characters', async () => {
    for (const search of ['%25', '_']) {
      const res = await http().get(`/exercises?search=${search}`).expect(200);
      expect(res.body.data).toEqual([]);
      expect(res.body.message).toBe('No exercises found');
    }
  });

  it('creates one row when two transactions add the same new exercise at once', async () => {
    await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        t.db.transaction((tx) =>
          catalog.resolveOrCreate(tx, ['Zercher Squat']),
        ),
      ),
    );
    const rows = await t.db
      .select()
      .from(exercises)
      .where(eq(exercises.normalizedName, 'zercher squat'));
    expect(rows).toHaveLength(1);
  });

  it('creates a new exercise named as first typed, with no muscle groups', async () => {
    const found = await t.db.transaction((tx) =>
      catalog.resolveOrCreate(tx, ['  Zercher   Squat ', 'zercher squat']),
    );
    expect([...found.values()]).toEqual([
      {
        id: expect.any(Number),
        name: 'Zercher   Squat',
        normalizedName: 'zercher squat',
        muscleGroups: [],
      },
    ]);
  });

  it('resolves aliases to the canonical exercise', async () => {
    expect((await catalog.findByName('barbell bench press'))?.name).toBe(
      'Bench Press',
    );
    const found = await t.db.transaction((tx) =>
      catalog.resolveOrCreate(tx, ['Flat Bench Press']),
    );
    expect(found.get('bench press')?.name).toBe('Bench Press');
    expect(
      (
        await t.db
          .select({ n: count() })
          .from(exercises)
          .where(eq(exercises.normalizedName, 'flat bench press'))
      )[0].n,
    ).toBe(0);
  });

  it('rejects an unknown muscle group filter with the valid list', async () => {
    const res = await http().get('/exercises?muscleGroup=chst').expect(400);
    expect(res.body.details[0]).toMatchObject({ path: 'muscleGroup' });
    expect(res.body.details[0].message).toMatch(
      /^muscleGroup must be one of: .*chest/,
    );
  });

  it('rejects a NUL in search with 400, not a database error', async () => {
    const res = await http().get('/exercises?search=a%00b').expect(400);
    expect(res.body.details).toEqual([
      {
        path: 'search',
        code: 'custom',
        message:
          'search must not contain control characters or invalid Unicode',
      },
    ]);
  });

  it('rejects unknown query parameters', async () => {
    const res = await http().get('/exercises?foo=1').expect(400);
    expect(res.body.details[0]).toMatchObject({
      path: 'foo',
      code: 'unrecognized_keys',
    });
  });

  it('lists muscle groups with display names, ordered by name', async () => {
    const res = await http().get('/muscle-groups').expect(200);
    expect(res.body.data).toContainEqual({ code: 'quads', name: 'Quadriceps' });
    expect(res.body.data).toHaveLength(12);
    const names = res.body.data.map((g: { name: string }) => g.name);
    expect(names).toEqual(
      [...names].sort((a: string, b: string) => a.localeCompare(b)),
    );
  });

  it('replaces links and removes groups dropped from the file on re-sync', async () => {
    const testCatalog: CatalogFile = {
      muscleGroups: defaultCatalog.muscleGroups.filter(
        (g) => g.code !== 'triceps',
      ),
      exercises: defaultCatalog.exercises.map((e) => ({
        ...e,
        muscleGroups:
          e.name === 'Bench Press'
            ? ['chest']
            : e.muscleGroups.filter((c) => c !== 'triceps'),
      })),
    };
    await catalogWith(testCatalog).sync();
    expect((await catalog.findByName('bench press'))?.muscleGroups).toEqual([
      'chest',
    ]);
    expect(
      await t.db
        .select()
        .from(muscleGroups)
        .where(eq(muscleGroups.code, 'triceps')),
    ).toHaveLength(0);
  });

  it('takes an exercise out of the list when it leaves the file, keeping its row', async () => {
    const testCatalog: CatalogFile = {
      ...defaultCatalog,
      exercises: defaultCatalog.exercises.filter((e) => e.name !== 'Plank'),
    };
    await catalogWith(testCatalog).sync();
    const res = await http().get('/exercises?search=plank').expect(200);
    expect(res.body.data).toEqual([]);
    expect(
      await t.db
        .select()
        .from(exercises)
        .where(eq(exercises.normalizedName, 'plank')),
    ).toHaveLength(1);
  });

  it('keeps one consistent catalog when two instances sync at once', async () => {
    await Promise.all([catalog.sync(), catalogWith(defaultCatalog).sync()]);
    expect((await t.db.select({ n: count() }).from(muscleGroups))[0].n).toBe(
      12,
    );
  });
});

describe('exercise catalog right after startup', () => {
  it('accepts a muscle group filter on the first request', async () => {
    const t = await createTestApp();
    try {
      await request(server(t.app))
        .get('/exercises?muscleGroup=chest')
        .expect(200);
    } finally {
      await t.close();
    }
  });
});
