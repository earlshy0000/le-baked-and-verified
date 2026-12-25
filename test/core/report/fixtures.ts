import { CADENCE } from '../../../src/core/risk/tiers.js';
import type { RiskAssessment, RiskSettings, Tier } from '../../../src/core/risk/types.js';
import type { AuditInput } from '../../../src/core/report/model.js';

// Default weights and thresholds from 02 §4.
export const settings: AuditInput['settings'] = {
  impactWeights: {
    revenue: 0.3,
    usersAffected: 0.25,
    dataIntegrity: 0.2,
    regulatory: 0.15,
    reputation: 0.1,
  },
  likelihoodWeights: { churn: 0.35, defectHistory: 0.3, complexity: 0.2, coverageGap: 0.15 },
  tierThresholds: { p0: 16, p1: 10, p2: 5 },
  floorP1IfImpact: 5,
  churnWindowDays: 90,
} satisfies RiskSettings & { churnWindowDays: number };

export function assessment(
  featureId: string,
  tier: Tier,
  score: number,
  coverageGap = 1,
  extra: Partial<RiskAssessment['inputs']> = {},
): RiskAssessment {
  return {
    featureId,
    impact: 2,
    likelihood: score / 2,
    score,
    tier,
    cadence: CADENCE[tier],
    inputs: {
      // An override implies its dimensions are rated 5 (03 §1.4), as assessRisk guarantees.
      impact: {
        revenue: 1,
        usersAffected: 1,
        dataIntegrity: 1,
        regulatory: 1,
        reputation: 1,
        ...Object.fromEntries((extra.overrides?.[0]?.dimensions ?? []).map((d) => [d, 5])),
      },
      signals: { churn: 1, defectHistory: 1, complexity: 1, coverageGap },
      churnLines: 0,
      overrides: [],
      ...extra,
    },
  };
}

export function input(assessments: RiskAssessment[], over: Partial<AuditInput> = {}): AuditInput {
  return {
    projectName: 'demo-shop',
    generatedAt: '2026-12-19T00:00:00.000Z',
    assessments,
    featureNames: Object.fromEntries(
      assessments.map((a) => [a.featureId, `Name of ${a.featureId}`]),
    ),
    settings,
    warnings: [],
    ...over,
  };
}
