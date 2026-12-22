import {
  Injectable,
  type ArgumentMetadata,
  type PipeTransform,
} from '@nestjs/common';
import type { z } from 'zod';
import { MESSAGES } from './api-messages.js';
import { ValidationError, type ErrorDetail } from './errors.js';

/** `['entries', 2, 'sets', 0, 'weight']` → `entries[2].sets[0].weight`. */
export function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((out, segment) => {
    if (typeof segment === 'number') return `${out}[${segment}]`;
    const name = String(segment);
    return out ? `${out}.${name}` : name;
  }, '');
}

export function toErrorDetails(
  issues: readonly z.core.$ZodIssue[],
): ErrorDetail[] {
  return issues.flatMap<ErrorDetail>((issue) =>
    issue.code === 'unrecognized_keys'
      ? // Point at each extra key rather than at the object holding it.
        issue.keys.map((key) => ({
          path: formatPath([...issue.path, key]),
          code: issue.code,
          message: MESSAGES.common.UNRECOGNIZED_KEY(key),
        }))
      : [
          {
            path: formatPath(issue.path),
            code: issue.code,
            message: issue.message,
          },
        ],
  );
}

/** Validates one route argument against a Zod schema and returns the parsed value. */
@Injectable()
export class ZodValidationPipe<
  T extends z.ZodType = z.ZodType,
> implements PipeTransform<unknown, z.output<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown, _metadata: ArgumentMetadata): z.output<T> {
    const result = this.schema.safeParse(value);
    if (!result.success)
      throw new ValidationError(toErrorDetails(result.error.issues));
    return result.data;
  }
}
