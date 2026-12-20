import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadCatalogFile, type CatalogFile } from './catalog-file.js';

const dir = mkdtempSync(path.join(tmpdir(), 'catalog-'));
let fileCount = 0;

function writeCatalog(content: unknown): string {
  const file = path.join(dir, `catalog-${++fileCount}.json`);
  writeFileSync(
    file,
    typeof content === 'string' ? content : JSON.stringify(content),
  );
  return file;
}

const valid: CatalogFile = {
  muscleGroups: [
    { code: 'chest', name: 'Chest' },
    { code: 'quads', name: 'Quadriceps' },
    { code: 'full_body', name: 'Full body' },
  ],
  exercises: [
    {
      name: 'Bench Press',
      aliases: ['Barbell Bench Press'],
      muscleGroups: ['chest'],
    },
    { name: 'Squat', aliases: [], muscleGroups: ['quads'] },
  ],
};

function withExercises(exercises: unknown[]) {
  return { ...valid, exercises };
}

describe('loadCatalogFile', () => {
  it('parses a valid file', () => {
    expect(loadCatalogFile(writeCatalog(valid))).toEqual(valid);
  });

  it('defaults aliases to an empty list', () => {
    const file = writeCatalog(
      withExercises([{ name: 'Squat', muscleGroups: ['quads'] }]),
    );
    expect(loadCatalogFile(file).exercises[0].aliases).toEqual([]);
  });

  it('parses the catalog shipped with the service', () => {
    const catalog = loadCatalogFile('config/exercises.json');
    expect(catalog.muscleGroups).toHaveLength(12);
    expect(catalog.exercises.length).toBeGreaterThanOrEqual(30);
  });

  it('refuses names that are the same after normalizing, naming the file', () => {
    const file = writeCatalog(
      withExercises([
        { name: 'Squat', muscleGroups: ['quads'] },
        { name: ' squat', muscleGroups: ['quads'] },
      ]),
    );
    expect(() => loadCatalogFile(file)).toThrow(file);
    expect(() => loadCatalogFile(file)).toThrow(/squat/);
  });

  it('refuses an alias that collides with another exercise', () => {
    const file = writeCatalog(
      withExercises([
        { name: 'Bench Press', aliases: ['Squat'], muscleGroups: ['chest'] },
        { name: 'Squat', muscleGroups: ['quads'] },
      ]),
    );
    expect(() => loadCatalogFile(file)).toThrow(/alias/i);
  });

  it('refuses the same alias on two exercises', () => {
    const file = writeCatalog(
      withExercises([
        { name: 'Bench Press', aliases: ['Press'], muscleGroups: ['chest'] },
        { name: 'Squat', aliases: ['press'], muscleGroups: ['quads'] },
      ]),
    );
    expect(() => loadCatalogFile(file)).toThrow(/alias/i);
  });

  it('refuses a duplicate muscle group code', () => {
    const file = writeCatalog({
      ...valid,
      muscleGroups: [
        ...valid.muscleGroups,
        { code: 'chest', name: 'Chest again' },
      ],
    });
    expect(() => loadCatalogFile(file)).toThrow(/chest/);
  });

  it('refuses badly formed codes', () => {
    for (const code of ['Quads', 'quads!', '1quads', '']) {
      const file = writeCatalog({
        ...valid,
        muscleGroups: [...valid.muscleGroups, { code, name: 'X' }],
      });
      expect(() => loadCatalogFile(file)).toThrow(file);
    }
  });

  it('refuses an exercise naming an unknown muscle group, naming both', () => {
    const file = writeCatalog(
      withExercises([{ name: 'Squat', muscleGroups: ['quad'] }]),
    );
    expect(() => loadCatalogFile(file)).toThrow(
      /Squat[\s\S]*quad|quad[\s\S]*Squat/,
    );
  });

  it('refuses an exercise listing a muscle group twice', () => {
    const file = writeCatalog(
      withExercises([{ name: 'Squat', muscleGroups: ['quads', 'quads'] }]),
    );
    expect(() => loadCatalogFile(file)).toThrow(/quads/);
  });

  it('refuses an exercise with no muscle groups', () => {
    const file = writeCatalog(
      withExercises([{ name: 'Squat', muscleGroups: [] }]),
    );
    expect(() => loadCatalogFile(file)).toThrow(file);
  });

  it('refuses a missing file or invalid JSON, naming the file', () => {
    expect(() => loadCatalogFile(path.join(dir, 'missing.json'))).toThrow(
      /missing\.json/,
    );
    const broken = writeCatalog('{ "muscleGroups": ');
    expect(() => loadCatalogFile(broken)).toThrow(broken);
  });
});
