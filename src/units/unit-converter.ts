import { Injectable } from '@nestjs/common';
import { UNITS, type Unit } from './units.registry.js';

/** Rounds to 2 decimals, half away from zero, tolerating binary error (1.005 → 1.01). Never returns -0. */
export function round2(n: number): number {
  const rounded =
    (Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * 100)) / 100;
  return rounded + 0;
}

export function toKg(weight: number, unit: Unit): number {
  return weight * UNITS[unit].toKg;
}

export function fromKg(weightKg: number, unit: Unit): number {
  return weightKg / UNITS[unit].toKg;
}

export type StoredWeight = { weight: number; unit: Unit; weightKg: number };

@Injectable()
export class UnitConverter {
  toKg(weight: number, unit: Unit): number {
    return toKg(weight, unit);
  }

  fromKg(weightKg: number, unit: Unit): number {
    return fromKg(weightKg, unit);
  }

  /**
   * The weight to show for a stored set. Unchanged when no unit is requested or the requested unit is
   * the one entered, so there is no conversion drift; otherwise converted from kg and rounded.
   */
  present(
    stored: StoredWeight,
    target: Unit | undefined,
  ): { weight: number; unit: Unit } {
    if (target === undefined || target === stored.unit) {
      return { weight: stored.weight, unit: stored.unit };
    }
    return {
      weight: round2(this.fromKg(stored.weightKg, target)),
      unit: target,
    };
  }
}
