import { estimated1RM, volume } from './pr-math.js';

describe('volume', () => {
  it('is reps times weight', () => {
    expect(volume(10, 100)).toBe(1000);
    expect(volume(8, 0)).toBe(0);
  });
});

describe('estimated1RM (Epley)', () => {
  it('applies weight × (1 + reps / 30)', () => {
    expect(estimated1RM(10, 100)).toBeCloseTo(133.3333, 4);
  });

  it('applies to 1-rep sets too, so they estimate 3.3% above the weight lifted', () => {
    expect(estimated1RM(1, 100)).toBeCloseTo(103.3333, 4);
  });

  it('is 0 for bodyweight sets', () => {
    expect(estimated1RM(5, 0)).toBe(0);
  });
});
