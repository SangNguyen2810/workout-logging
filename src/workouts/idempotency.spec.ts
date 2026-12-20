import { requestHash } from './idempotency.js';

describe('requestHash', () => {
  const body = {
    entries: [
      {
        performedAt: new Date('2026-12-16T23:00:00Z'),
        exerciseName: 'Bench Press',
        sets: [{ reps: 5, weight: 100, unit: 'kg' }],
      },
    ],
  };

  it('is a SHA-256 hex digest', () => {
    expect(requestHash(body)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('ignores object key order', () => {
    const reordered = {
      entries: [
        {
          sets: [{ unit: 'kg', weight: 100, reps: 5 }],
          exerciseName: 'Bench Press',
          performedAt: new Date('2026-12-16T23:00:00Z'),
        },
      ],
    };
    expect(requestHash(reordered)).toBe(requestHash(body));
  });

  it('changes when a set changes', () => {
    const changed = structuredClone(body);
    changed.entries[0].sets[0].weight = 102.5;
    expect(requestHash(changed)).not.toBe(requestHash(body));
  });

  it('keeps array order significant', () => {
    const twoSets = { sets: [{ reps: 5 }, { reps: 3 }] };
    expect(requestHash({ sets: [...twoSets.sets].reverse() })).not.toBe(
      requestHash(twoSets),
    );
  });

  it('hashes dates by their instant', () => {
    expect(requestHash({ at: new Date('2026-12-16T23:00:00.000Z') })).toBe(
      requestHash({ at: new Date('2026-12-16T23:00:00Z') }),
    );
  });
});
