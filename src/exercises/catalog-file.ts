import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { formatPath } from '../common/zod-validation.pipe.js';
import { normalizeExerciseName } from './normalize-name.js';

export const MUSCLE_GROUP_CODE_RE = /^[a-z][a-z_]{0,39}$/;

const catalogFileSchema = z
  .strictObject({
    muscleGroups: z
      .array(
        z.strictObject({
          code: z
            .string()
            .regex(MUSCLE_GROUP_CODE_RE, 'must match ^[a-z][a-z_]{0,39}$'),
          name: z.string().trim().min(1).max(100),
        }),
      )
      .min(1),
    exercises: z.array(
      z.strictObject({
        name: z.string().trim().min(1).max(100),
        aliases: z.array(z.string().trim().min(1).max(100)).default([]),
        muscleGroups: z.array(z.string()).min(1),
      }),
    ),
  })
  .superRefine((file, ctx) => {
    const codes = new Set<string>();
    file.muscleGroups.forEach((group, i) => {
      if (codes.has(group.code)) {
        ctx.addIssue({
          code: 'custom',
          path: ['muscleGroups', i, 'code'],
          message: `duplicate code "${group.code}"`,
        });
      }
      codes.add(group.code);
    });

    // Every name and alias, normalized, must point at exactly one exercise.
    const owners = new Map<string, { exercise: string; label: string }>();
    const claim = (
      key: string,
      exercise: string,
      label: string,
      path: (string | number)[],
    ) => {
      const owner = owners.get(key);
      if (owner && owner.exercise !== exercise) {
        ctx.addIssue({
          code: 'custom',
          path,
          message: `${label} collides with ${owner.label} (both "${key}" after normalizing)`,
        });
      }
      if (!owner) owners.set(key, { exercise, label });
    };
    file.exercises.forEach((exercise, i) => {
      claim(
        normalizeExerciseName(exercise.name),
        `${i}`,
        `name "${exercise.name}"`,
        ['exercises', i, 'name'],
      );
      exercise.aliases.forEach((alias, j) => {
        claim(
          normalizeExerciseName(alias),
          `${i}`,
          `alias "${alias}" of "${exercise.name}"`,
          ['exercises', i, 'aliases', j],
        );
      });

      const seen = new Set<string>();
      exercise.muscleGroups.forEach((code, j) => {
        const path = ['exercises', i, 'muscleGroups', j];
        if (!codes.has(code)) {
          ctx.addIssue({
            code: 'custom',
            path,
            message: `"${exercise.name}" names unknown muscle group "${code}"`,
          });
        } else if (seen.has(code)) {
          ctx.addIssue({
            code: 'custom',
            path,
            message: `"${exercise.name}" lists muscle group "${code}" twice`,
          });
        }
        seen.add(code);
      });
    });
  });

export type CatalogFile = z.output<typeof catalogFileSchema>;
export type CatalogEntry = CatalogFile['exercises'][number];
export type MuscleGroup = CatalogFile['muscleGroups'][number];

/**
 * Reads and validates the exercise catalog. Any problem throws with the file path and every issue, so
 * the service refuses to start on a bad catalog instead of syncing half of it.
 */
export function loadCatalogFile(path: string): CatalogFile {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(
      `Cannot read exercise catalog ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const result = catalogFileSchema.safeParse(raw);
  if (!result.success) {
    const problems = result.error.issues.map(
      (issue) => `  ${formatPath(issue.path) || '(file)'}: ${issue.message}`,
    );
    throw new Error(
      `Invalid exercise catalog ${path}:\n${problems.join('\n')}`,
    );
  }
  return result.data;
}
