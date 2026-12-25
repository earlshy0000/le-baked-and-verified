// Plain data shapes for core/risk (03 §1). Structurally compatible with Config['risk'].

export type Tier = 'P0' | 'P1' | 'P2' | 'P3';

// Type aliases (not interfaces) so they are assignable to Record<string, number>.
export type ImpactRatings = {
  revenue: number;
  usersAffected: number;
  dataIntegrity: number;
  regulatory: number;
  reputation: number;
};

export type LikelihoodSignals = {
  churn: number;
  defectHistory: number;
  complexity: number;
  coverageGap: number;
};

export interface RiskSettings {
  impactWeights: ImpactRatings;
  likelihoodWeights: LikelihoodSignals;
  tierThresholds: { p0: number; p1: number; p2: number };
  floorP1IfImpact: number;
}

export interface CoverageInput {
  /** Feature-level test globs matched at least one test file. */
  featureTestsMatch: boolean;
  /** One entry per path: null = no per-path tests declared, else whether its globs matched. */
  pathTestsMatch: (boolean | null)[];
}

export interface FeatureRiskInput {
  id: string;
  impact: ImpactRatings;
  complexity: number;
  defectsLast90d: number;
  /** Lines added + deleted in the churn window; null = the feature has no mapping globs. */
  churnLines: number | null;
  coverage: CoverageInput;
}

export type FloorDimension = 'revenue' | 'dataIntegrity' | 'regulatory';

export interface Override {
  rule: 'floorP1IfImpact';
  dimensions: FloorDimension[];
  from: Tier;
  to: 'P1';
}

export interface Cadence {
  runs: string;
  failurePolicy: string;
}

export interface RiskAssessment {
  featureId: string;
  /** Full precision; round only for display (decisions.md). */
  impact: number;
  likelihood: number;
  score: number;
  tier: Tier;
  cadence: Cadence;
  inputs: {
    impact: ImpactRatings;
    signals: LikelihoodSignals;
    churnLines: number | null;
    overrides: Override[];
  };
}

export interface RiskWarning {
  featureId: string;
  message: string;
}
