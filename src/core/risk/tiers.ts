import type { Cadence, FloorDimension, ImpactRatings, Override, Tier } from './types.js';

// Absorbs float noise only (e.g. 9.999999999999998 for a real 10); this is not display rounding.
const EPSILON = 1e-9;

/** 03 §1.3, on the unrounded score: 9.96 is P2 even though it displays as "10.0". */
export function tierFor(score: number, t: { p0: number; p1: number; p2: number }): Tier {
  if (score >= t.p0 - EPSILON) return 'P0';
  if (score >= t.p1 - EPSILON) return 'P1';
  if (score >= t.p2 - EPSILON) return 'P2';
  return 'P3';
}

const FLOOR_DIMENSIONS: FloorDimension[] = ['revenue', 'dataIntegrity', 'regulatory'];

/** 03 §1.3 safety floor: a floor dimension rated ≥ floor lifts P2/P3 to P1 (decisions.md). */
export function applySafetyFloor(
  tier: Tier,
  ratings: ImpactRatings,
  floor: number,
): { tier: Tier; override?: Override } {
  const dimensions = FLOOR_DIMENSIONS.filter((d) => ratings[d] >= floor);
  if (dimensions.length === 0 || tier === 'P0' || tier === 'P1') return { tier };
  return { tier: 'P1', override: { rule: 'floorP1IfImpact', dimensions, from: tier, to: 'P1' } };
}

/** 03 §1.4. */
export const CADENCE: Record<Tier, Cadence> = {
  P0: { runs: 'Every PR + post-deploy smoke', failurePolicy: 'Blocks merge and deploy' },
  P1: {
    runs: 'PRs that touch the feature (via `select`) + nightly',
    failurePolicy: 'Blocks merge when selected',
  },
  P2: { runs: 'Nightly', failurePolicy: 'Ticket created, no block' },
  P3: { runs: 'Weekly (or before a major release)', failurePolicy: 'Reviewed weekly' },
};
