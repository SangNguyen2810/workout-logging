/**
 * The only place units are defined. Validation, conversion, the `unit` query parameter and the
 * docs all derive from this object, so adding a unit is one line here plus a test.
 */
export const UNITS = {
  kg: { toKg: 1 },
  lb: { toKg: 0.45359237 },
} as const;

export type Unit = keyof typeof UNITS;

export const UNIT_CODES = Object.keys(UNITS) as [Unit, ...Unit[]];

/** The storage unit (factor 1) and the default unit for personal records. */
export const BASE_UNIT: Unit = 'kg';
