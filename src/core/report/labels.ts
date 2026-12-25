// Plain names for the rating dimensions in client text (Earl, 2026-12-25); config keys stay camelCase.
import type { ImpactRatings, LikelihoodSignals, RiskAssessment } from '../risk/types.js';

export const DIMENSION_LABEL: Record<keyof ImpactRatings | keyof LikelihoodSignals, string> = {
  revenue: 'Revenue',
  usersAffected: 'Users affected',
  dataIntegrity: 'Data integrity',
  regulatory: 'Regulatory',
  reputation: 'Reputation',
  churn: 'Code churn',
  defectHistory: 'Defect history',
  complexity: 'Complexity',
  coverageGap: 'Test coverage gap',
};

/** "Data integrity is rated 5", "Data integrity and Regulatory are rated 5": why the floor applied. */
export function ratedPhrase(a: RiskAssessment): string {
  const dims = a.inputs.overrides[0]?.dimensions ?? [];
  const values = dims.map((d) => a.inputs.impact[d]);
  if (dims.length > 1 && values.every((v) => v === values[0])) {
    return `${dims.map((d) => DIMENSION_LABEL[d]).join(' and ')} are rated ${String(values[0])}`;
  }
  return dims
    .map((d) => `${DIMENSION_LABEL[d]} is rated ${String(a.inputs.impact[d])}`)
    .join(' and ');
}

/** The tier-table note when the minimum tier (safety floor, 03 §1.4) raised the feature. */
export function raisedNote(a: RiskAssessment): string | null {
  const o = a.inputs.overrides[0];
  return o === undefined ? null : `Raised from ${o.from}: ${ratedPhrase(a)}.`;
}

// The data notes assess can give, in words for a client (others pass through unchanged).
const NOTES: Record<string, string> = {
  'churn unknown: no mapping globs':
    'code churn unknown: no source files are mapped to this feature, so churn counts as 1 (the lowest).',
  'churn not ranked: only one feature has mapping globs':
    'code churn not ranked: only this feature has source files mapped, so churn counts as 1 (the lowest).',
  'shallow clone: churn incomplete, use fetch-depth: 0':
    'code churn may be too low: the git history is incomplete (a shallow clone).',
};

export const plainNote = (message: string): string => NOTES[message] ?? message;
