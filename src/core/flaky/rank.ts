import type { FlakyConfig } from './types.js';

// Absorbs float noise only, as in core/risk/tiers.ts: 1/50 is exactly the 2% boundary.
const EPSILON = 1e-9;

export type FlakeStatus = 'insufficient-data' | 'stable' | 'investigate' | 'quarantine';

/** 03 §2.3, clamped to [0, 1]: the formula gives -2e-17 for (0, 10). */
export function wilsonLower(k: number, n: number, z = 1.96): number {
  if (n === 0) return 0;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.min(1, Math.max(0, (centre - margin) / denom));
}

/** 03 §2.4 on the raw rate; boundaries are inclusive (exactly 2% → investigate). */
export function flakeStatus(flakyRuns: number, runs: number, cfg: FlakyConfig): FlakeStatus {
  if (runs < cfg.minRuns) return 'insufficient-data';
  const rate = flakyRuns / runs;
  if (rate >= cfg.quarantineRate - EPSILON) return 'quarantine';
  if (rate >= cfg.investigateRate - EPSILON) return 'investigate';
  return 'stable';
}

type Rankable = { testId: string; wilson: number; flakeRate: number; flakyRuns: number };

/** Wilson lower bound, then raw rate, then flaky runs (all descending), then test id. */
export const compareRanked = (a: Rankable, b: Rankable): number =>
  b.wilson - a.wilson ||
  b.flakeRate - a.flakeRate ||
  b.flakyRuns - a.flakyRuns ||
  (a.testId < b.testId ? -1 : a.testId > b.testId ? 1 : 0);
