/**
 * The key exercises are matched by: Unicode-compatible form (full-width letters folded), trimmed,
 * internal whitespace collapsed to one space, lowercased. "Bench Press" and " bench  press" match.
 */
export function normalizeExerciseName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}
