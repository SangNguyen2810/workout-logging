import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Tx } from '../database/database.module.js';
import type { CatalogFile, MuscleGroup } from './catalog-file.js';
import {
  ExercisesRepository,
  type ExerciseRow,
} from './exercises.repository.js';
import { normalizeExerciseName } from './normalize-name.js';

/** Where the catalog comes from; the default reads `EXERCISE_CATALOG_PATH`. */
export interface CatalogSource {
  load(): CatalogFile;
}

export const CATALOG_SOURCE = Symbol('CATALOG_SOURCE');

/**
 * The exercise catalog: synced from the config file at startup, then kept in memory for alias
 * resolution and muscle group validation. Exercises clients type that aren't in the catalog are
 * still created, with no muscle groups.
 */
@Injectable()
export class ExerciseCatalogService implements OnModuleInit {
  private aliases = new Map<string, string>();
  private groups: MuscleGroup[] = [];
  private canonicalAliases: { alias: string; canonical: string }[] = [];

  constructor(
    private readonly repository: ExercisesRepository,
    @Inject(CATALOG_SOURCE) private readonly source: CatalogSource,
  ) {}

  /** Nest awaits this before the app listens, so the catalog is synced before any request. */
  async onModuleInit(): Promise<void> {
    await this.sync();
  }

  async sync(): Promise<void> {
    const file = this.source.load();
    await this.repository.syncCatalog(file);

    const aliases = new Map<string, string>();
    const canonicalAliases: { alias: string; canonical: string }[] = [];
    for (const exercise of file.exercises) {
      const canonical = normalizeExerciseName(exercise.name);
      aliases.set(canonical, canonical);
      for (const alias of exercise.aliases) {
        const key = normalizeExerciseName(alias);
        aliases.set(key, canonical);
        canonicalAliases.push({ alias: key, canonical });
      }
    }
    this.aliases = aliases;
    this.canonicalAliases = canonicalAliases;
    this.groups = await this.repository.listMuscleGroups();
  }

  muscleGroups(): MuscleGroup[] {
    return this.groups;
  }

  muscleGroupCodes(): string[] {
    return this.groups.map((g) => g.code);
  }

  /** The normalized name an exercise is stored under, with aliases resolved. */
  canonicalName(name: string): string {
    const normalized = normalizeExerciseName(name);
    return this.aliases.get(normalized) ?? normalized;
  }

  /**
   * Finds or creates the exercises for the given names inside the caller's transaction, keyed by
   * canonical normalized name. A new exercise is named as the client first spelled it.
   */
  async resolveOrCreate(
    tx: Tx,
    names: string[],
  ): Promise<Map<string, ExerciseRow>> {
    const wanted = new Map<string, string>();
    for (const name of names) {
      const key = this.canonicalName(name);
      if (!wanted.has(key)) wanted.set(key, name.trim());
    }
    // Sorted, so concurrent requests adding the same new exercises lock their rows in one order (no deadlock).
    const keys = [...wanted.keys()].sort();
    await this.repository.insertMissing(
      tx,
      keys.map((normalizedName) => ({
        normalizedName,
        name: wanted.get(normalizedName)!,
      })),
    );
    const rows = await this.repository.findByNormalizedNames(keys, tx);
    return new Map(rows.map((row) => [row.normalizedName, row]));
  }

  async findByName(name: string): Promise<ExerciseRow | null> {
    const [row] = await this.repository.findByNormalizedNames([
      this.canonicalName(name),
    ]);
    return row ?? null;
  }

  /** Exercises by id, with their muscle groups, keyed by id. */
  async findByIds(ids: number[]): Promise<Map<number, ExerciseRow>> {
    const rows = await this.repository.findByIds([...new Set(ids)]);
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * Exercise ids matching a name search and/or muscle group, or null when neither is given (no
   * restriction). The search is normalized like names and also matches aliases.
   */
  async findIds(filter: {
    search?: string;
    muscleGroup?: string;
  }): Promise<number[] | null> {
    if (filter.search === undefined && filter.muscleGroup === undefined)
      return null;
    const search =
      filter.search === undefined
        ? undefined
        : normalizeExerciseName(filter.search);
    const aliasMatches =
      search === undefined
        ? []
        : [
            ...new Set(
              this.canonicalAliases
                .filter((a) => a.alias.includes(search))
                .map((a) => a.canonical),
            ),
          ];
    return this.repository.findIds({
      search,
      aliasMatches,
      muscleGroup: filter.muscleGroup,
    });
  }

  async listCatalog(filter: {
    search?: string;
    muscleGroup?: string;
  }): Promise<ExerciseRow[]> {
    return this.repository.listCatalog(await this.findIds(filter));
  }
}
