import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../../src/config/schema.js';
import { CONFIG_TEMPLATE } from '../../../src/config/templates.js';
import { assessRisk, impactScore } from '../../../src/core/risk/score.js';
import type { FeatureRiskInput, RiskSettings } from '../../../src/core/risk/types.js';

// Default weights and thresholds from 02 §4.
const settings: RiskSettings = {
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
};

// 03 §1.5 worked examples. Churn is ranked across the batch [checkout, profile-edit,
// payment-webhook, search] = [300, 0, 0, 900] lines: 300 has rank 3 of 4 → percent rank 2/3 → 4.
const checkout: FeatureRiskInput = {
  id: 'checkout',
  impact: { revenue: 5, usersAffected: 5, dataIntegrity: 4, regulatory: 3, reputation: 5 },
  complexity: 4,
  defectsLast90d: 3, // → 4
  churnLines: 300, // → 4 (see batch above)
  coverage: { featureTestsMatch: false, pathTestsMatch: [true, null] }, // → 3
};
const profileEdit: FeatureRiskInput = {
  id: 'profile-edit',
  impact: { revenue: 1, usersAffected: 2, dataIntegrity: 3, regulatory: 2, reputation: 2 },
  complexity: 1,
  defectsLast90d: 1, // → 2
  churnLines: 0, // → 1
  coverage: { featureTestsMatch: false, pathTestsMatch: [true, false] }, // → 3
};
const paymentWebhook: FeatureRiskInput = {
  id: 'payment-webhook',
  impact: { revenue: 5, usersAffected: 1, dataIntegrity: 4, regulatory: 1, reputation: 3 },
  complexity: 2,
  defectsLast90d: 0, // → 1
  churnLines: 0, // → 1
  coverage: { featureTestsMatch: true, pathTestsMatch: [] }, // → 1
};
// Busiest feature in the batch (→ 5), so checkout's 300 lines rank at 4.
const busier: FeatureRiskInput = { ...paymentWebhook, id: 'search', churnLines: 900 };

describe('impactScore (03 §1.1)', () => {
  it('checkout → 4.5, profile-edit → 1.9, payment-webhook → 3.0', () => {
    expect(impactScore(settings.impactWeights, checkout.impact)).toBeCloseTo(4.5, 10);
    expect(impactScore(settings.impactWeights, profileEdit.impact)).toBeCloseTo(1.9, 10);
    expect(impactScore(settings.impactWeights, paymentWebhook.impact)).toBeCloseTo(3.0, 10);
  });
});

describe('assessRisk worked examples (03 §1.5)', () => {
  const { assessments, warnings } = assessRisk(
    [checkout, profileEdit, paymentWebhook, busier],
    settings,
  );
  const byId = (id: string) => {
    const a = assessments.find((x) => x.featureId === id);
    if (!a) throw new Error(`no assessment for ${id}`);
    return a;
  };

  it('checkout: 4.5 × 3.85 = 17.325 → P0, no override', () => {
    const a = byId('checkout');
    expect(a.inputs.signals).toEqual({ churn: 4, defectHistory: 4, complexity: 4, coverageGap: 3 });
    expect(a.impact).toBeCloseTo(4.5, 10);
    expect(a.likelihood).toBeCloseTo(3.85, 10);
    expect(a.score).toBeCloseTo(17.325, 10);
    expect(a.tier).toBe('P0');
    expect(a.inputs.overrides).toEqual([]);
    expect(a.cadence.runs).toBe('Every PR + post-deploy smoke');
  });

  it('profile-edit: 1.9 × 1.6 = 3.04 → P3', () => {
    const a = byId('profile-edit');
    expect(a.inputs.signals).toEqual({ churn: 1, defectHistory: 2, complexity: 1, coverageGap: 3 });
    expect(a.likelihood).toBeCloseTo(1.6, 10);
    expect(a.score).toBeCloseTo(3.04, 10);
    expect(a.tier).toBe('P3');
    expect(a.inputs.overrides).toEqual([]);
  });

  it('payment-webhook: 3.0 × 1.2 = 3.6 → P3, override lifts to P1 and is recorded', () => {
    const a = byId('payment-webhook');
    expect(a.inputs.signals).toEqual({ churn: 1, defectHistory: 1, complexity: 2, coverageGap: 1 });
    expect(a.likelihood).toBeCloseTo(1.2, 10);
    expect(a.score).toBeCloseTo(3.6, 10);
    expect(a.tier).toBe('P1');
    expect(a.inputs.overrides).toEqual([
      { rule: 'floorP1IfImpact', dimensions: ['revenue'], from: 'P3', to: 'P1' },
    ]);
    expect(a.cadence.failurePolicy).toBe('Blocks merge when selected');
  });

  it('keeps full precision (no rounding in core)', () => {
    expect(byId('checkout').score).not.toBe(17.3);
  });

  it('keeps input order and records raw churn', () => {
    expect(assessments.map((a) => a.featureId)).toEqual([
      'checkout',
      'profile-edit',
      'payment-webhook',
      'search',
    ]);
    expect(byId('checkout').inputs.churnLines).toBe(300);
    expect(warnings).toEqual([]);
  });
});

describe('assessRisk: unmapped features and invalid weights', () => {
  it('passes through the churn-unknown warning', () => {
    const { assessments, warnings } = assessRisk([{ ...checkout, churnLines: null }], settings);
    expect(assessments[0]?.inputs.signals.churn).toBe(1);
    expect(warnings).toEqual([
      { featureId: 'checkout', message: 'churn unknown: no mapping globs' },
    ]);
  });

  it.each([
    ['impactWeights', { ...settings.impactWeights, revenue: 0.302 }],
    ['likelihoodWeights', { ...settings.likelihoodWeights, churn: 0.348 }],
  ] as const)('throws when %s do not sum to 1 (±0.001)', (key, weights) => {
    expect(() => assessRisk([checkout], { ...settings, [key]: weights })).toThrow(
      new RangeError(`${key} must sum to 1.0 (±0.001)`),
    );
  });

  it('accepts a sum within ±0.001', () => {
    const impactWeights = { ...settings.impactWeights, revenue: 0.3005 };
    expect(() => assessRisk([checkout], { ...settings, impactWeights })).not.toThrow();
  });
});

describe('assessRisk with the loaded config', () => {
  it("accepts Config['risk'] as RiskSettings", () => {
    const fromConfig: RiskSettings = parseConfig(CONFIG_TEMPLATE, 'template').risk;
    const batch = [checkout, profileEdit, paymentWebhook, busier];
    expect(assessRisk(batch, fromConfig)).toEqual(assessRisk(batch, settings));
  });
});
