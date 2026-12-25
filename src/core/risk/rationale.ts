// The computed rationale (04 §1 "Without AI" for risk.rationale): rule-based, never AI-labelled.
import { fixed } from '../report/format.js';
import { ratedPhrase } from '../report/labels.js';
import { tierFor } from './tiers.js';
import type { RiskAssessment, RiskSettings } from './types.js';

/** Rounded like the tables, but never up to the next threshold (9.96 stays 9.96, not 10.0). */
function scoreText(score: number, t: RiskSettings['tierThresholds']): string {
  const shown = fixed(score, 1);
  return [t.p0, t.p1, t.p2].some((x) => score < x && Number(shown) >= x) ? fixed(score, 2) : shown;
}

export function rationaleTemplate(a: RiskAssessment, t: RiskSettings['tierThresholds']): string {
  const head = `Why ${a.tier}: score ${scoreText(a.score, t)} from impact ${fixed(a.impact, 1)} and likelihood ${fixed(a.likelihood, 1)}`;
  const byScore = tierFor(a.score, t);
  if (byScore !== a.tier && a.inputs.overrides.length > 0) {
    return `${head}, which alone gives ${byScore}; raised to ${a.tier} because ${ratedPhrase(a)}.`;
  }
  const band = {
    P0: `at or above the P0 threshold ${String(t.p0)}`,
    P1: `at or above the P1 threshold ${String(t.p1)} and below ${String(t.p0)}`,
    P2: `at or above the P2 threshold ${String(t.p2)} and below ${String(t.p1)}`,
    P3: `below the P2 threshold ${String(t.p2)}`,
  }[byScore];
  return `${head}, ${band}.`;
}
