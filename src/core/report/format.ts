import type { Override } from '../risk/types.js';

/** Half-up display rounding; the 1e-9 nudge stops 2.25 × 1.8 = 4.0499… from showing as 4.0. */
export function fixed(value: number, digits: number): string {
  const f = 10 ** digits;
  return (Math.round(value * f + 1e-9) / f).toFixed(digits);
}

export const pct = (v: number | null) => (v === null ? 'n/a' : `${fixed(v * 100, 1)}%`);
export const hours = (v: number | null) => (v === null ? 'n/a' : `${fixed(v, 1)} h`);
export const signed = (v: number, digits: number) => `${v > 0 ? '+' : ''}${fixed(v, digits)}`;

/** "P3 -> P1 (revenue)" for each override, or null when there is none. */
export function overrideNote(overrides: Override[]): string | null {
  if (overrides.length === 0) return null;
  return overrides.map((o) => `${o.from} -> ${o.to} (${o.dimensions.join(', ')})`).join('; ');
}
