import type { CoverageInput, LikelihoodSignals, RiskWarning } from './types.js';

/**
 * Churn levels 1–5 by percent rank (03 §1.2, decisions.md). Percent rank is (r − 1) / (n − 1)
 * with r the highest rank among tied values, so ties take the upper bucket. 0 lines → 1, and a
 * feature without mapping globs (null) → 1 plus a warning, outside the ranking.
 */
export function churnLevels(churn: { id: string; lines: number | null }[]): {
  levels: Record<string, number>;
  warnings: RiskWarning[];
} {
  const levels: Record<string, number> = {};
  const warnings: RiskWarning[] = [];
  const ranked = churn.flatMap((c) => (c.lines === null ? [] : [c.lines]));
  const n = ranked.length;
  for (const { id, lines } of churn) {
    if (n === 1 && lines !== null) {
      warnings.push({
        featureId: id,
        message: 'churn not ranked: only one feature has mapping globs',
      });
    }
    if (lines === null) {
      levels[id] = 1;
      warnings.push({ featureId: id, message: 'churn unknown: no mapping globs' });
    } else if (lines === 0 || n === 1) {
      levels[id] = 1; // a lone feature has no spread to rank against
    } else {
      const r = ranked.filter((v) => v <= lines).length;
      levels[id] = bucket(r - 1, n - 1);
    }
  }
  return { levels, warnings };
}

/** ≤20th → 1 … ≤80th → 5, compared in integers: 3/5·100 is 60.00000000000001 in floats. */
function bucket(num: number, den: number): number {
  for (let k = 1; k <= 4; k++) if (5 * num <= k * den) return k;
  return 5;
}

/** 03 §1.2: 0 → 1, 1 → 2, 2 → 3, 3–4 → 4, ≥5 → 5. */
export function defectLevel(defectsLast90d: number): number {
  if (defectsLast90d >= 5) return 5;
  if (defectsLast90d >= 3) return 4;
  return defectsLast90d + 1;
}

/**
 * 03 §1.2 + decisions.md: no matching tests → 5; feature-level tests cover every path → 1;
 * otherwise 1 if every path has a matching test, 3 if some path has none.
 * shortcut: ignores whether the tests pass, until results ingest exists (v0.2).
 */
export function coverageGap(c: CoverageInput): 1 | 3 | 5 {
  if (c.featureTestsMatch) return 1;
  if (!c.pathTestsMatch.some((m) => m === true)) return 5;
  return c.pathTestsMatch.every((m) => m === true) ? 1 : 3;
}

export function likelihood(weights: LikelihoodSignals, signals: LikelihoodSignals): number {
  return (
    weights.churn * signals.churn +
    weights.defectHistory * signals.defectHistory +
    weights.complexity * signals.complexity +
    weights.coverageGap * signals.coverageGap
  );
}
