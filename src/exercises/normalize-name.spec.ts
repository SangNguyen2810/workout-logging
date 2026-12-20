import { normalizeExerciseName } from './normalize-name.js';

describe('normalizeExerciseName', () => {
  it('trims, collapses internal whitespace and lowercases', () => {
    expect(normalizeExerciseName('  Bench   Press ')).toBe('bench press');
    expect(normalizeExerciseName('BENCH\tPRESS')).toBe('bench press');
    expect(normalizeExerciseName('Bench\u00a0Press')).toBe('bench press'); // no-break space
  });

  it('folds full-width characters', () => {
    expect(normalizeExerciseName('Ｂench Press')).toBe('bench press');
  });

  it('keeps punctuation that tells exercises apart', () => {
    expect(normalizeExerciseName('T-Bar Row')).toBe('t-bar row');
  });

  it('returns an empty string for whitespace only', () => {
    expect(normalizeExerciseName('   ')).toBe('');
  });
});
