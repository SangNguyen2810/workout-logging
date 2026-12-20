import { round2, UnitConverter } from './unit-converter.js';
import { BASE_UNIT, UNIT_CODES, UNITS } from './units.registry.js';

describe('units registry', () => {
  it('stores weights in a base unit with a factor of 1', () => {
    expect(UNITS[BASE_UNIT].toKg).toBe(1);
  });

  it('lists every registered unit code', () => {
    expect(UNIT_CODES).toEqual(Object.keys(UNITS));
  });
});

describe('UnitConverter', () => {
  const c = new UnitConverter();

  it('converts to and from kg', () => {
    expect(c.toKg(100, 'lb')).toBeCloseTo(45.359237, 6);
    expect(c.fromKg(45.359237, 'lb')).toBeCloseTo(100, 6);
  });

  it('returns the weight as entered when the requested unit matches', () => {
    expect(
      c.present({ weight: 185, unit: 'lb', weightKg: c.toKg(185, 'lb') }, 'lb'),
    ).toEqual({ weight: 185, unit: 'lb' });
  });

  it('converts from the stored kg value and rounds to 2 decimals', () => {
    expect(
      c.present({ weight: 185, unit: 'lb', weightKg: c.toKg(185, 'lb') }, 'kg'),
    ).toEqual({ weight: 83.91, unit: 'kg' });
  });

  it('returns the weight as entered when no unit is requested', () => {
    expect(
      c.present({ weight: 100, unit: 'kg', weightKg: 100 }, undefined),
    ).toEqual({ weight: 100, unit: 'kg' });
  });

  it('does not round a weight returned as entered', () => {
    expect(
      c.present({ weight: 102.125, unit: 'kg', weightKg: 102.125 }, 'kg'),
    ).toEqual({ weight: 102.125, unit: 'kg' });
  });

  it('round-trips every registered unit', () => {
    for (const u of UNIT_CODES)
      expect(c.fromKg(c.toKg(72.5, u), u)).toBeCloseTo(72.5, 9);
  });
});

describe('round2', () => {
  it('rounds half up at 2 decimals, including values with binary error', () => {
    expect(round2(0.125)).toBe(0.13);
    expect(round2(1.005)).toBe(1.01);
    expect(round2(83.914_6)).toBe(83.91);
    expect(round2(0)).toBe(0);
  });

  it('rounds negative values half away from zero, without returning -0', () => {
    expect(round2(-0.125)).toBe(-0.13);
    expect(round2(-40)).toBe(-40);
    expect(Object.is(round2(-0.001), 0)).toBe(true);
  });
});
