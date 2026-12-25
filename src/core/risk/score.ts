import { churnLevels, coverageGap, defectLevel, likelihood } from './likelihood.js';
import { applySafetyFloor, CADENCE, tierFor } from './tiers.js';
import type {
  FeatureRiskInput,
  ImpactRatings,
  LikelihoodSignals,
  RiskAssessment,
  RiskSettings,
  RiskWarning,
} from './types.js';

/** 03 §1.1: Σ impactWeights[d] × rating[d]. */
export function impactScore(weights: ImpactRatings, ratings: ImpactRatings): number {
  return (
    weights.revenue * ratings.revenue +
    weights.usersAffected * ratings.usersAffected +
    weights.dataIntegrity * ratings.dataIntegrity +
    weights.regulatory * ratings.regulatory +
    weights.reputation * ratings.reputation
  );
}

// Config loading checks this too; core re-checks because it may get data from elsewhere.
function assertSumsToOne(name: string, weights: Record<string, number>): void {
  const sum = Object.values(weights).reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 1) > 0.001) throw new RangeError(`${name} must sum to 1.0 (±0.001)`);
}

/** Scores every feature (03 §1). Churn is ranked across the whole batch, so pass all features. */
export function assessRisk(
  features: FeatureRiskInput[],
  settings: RiskSettings,
): { assessments: RiskAssessment[]; warnings: RiskWarning[] } {
  assertSumsToOne('impactWeights', settings.impactWeights);
  assertSumsToOne('likelihoodWeights', settings.likelihoodWeights);
  const churn = churnLevels(features.map((f) => ({ id: f.id, lines: f.churnLines })));

  const assessments = features.map((f): RiskAssessment => {
    const signals: LikelihoodSignals = {
      churn: churn.levels[f.id] ?? 1,
      defectHistory: defectLevel(f.defectsLast90d),
      complexity: f.complexity,
      coverageGap: coverageGap(f.coverage),
    };
    const impact = impactScore(settings.impactWeights, f.impact);
    const like = likelihood(settings.likelihoodWeights, signals);
    const score = impact * like;
    const floored = applySafetyFloor(
      tierFor(score, settings.tierThresholds),
      f.impact,
      settings.floorP1IfImpact,
    );
    return {
      featureId: f.id,
      impact,
      likelihood: like,
      score,
      tier: floored.tier,
      cadence: CADENCE[floored.tier],
      inputs: {
        impact: f.impact,
        signals,
        churnLines: f.churnLines,
        overrides: floored.override ? [floored.override] : [],
      },
    };
  });
  return { assessments, warnings: churn.warnings };
}
