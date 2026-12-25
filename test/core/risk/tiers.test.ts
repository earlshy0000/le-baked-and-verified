import { describe, expect, it } from 'vitest';
import { applySafetyFloor, CADENCE, tierFor } from '../../../src/core/risk/tiers.js';
import type { ImpactRatings } from '../../../src/core/risk/types.js';

const thresholds = { p0: 16, p1: 10, p2: 5 };

describe('tierFor (03 §1.3)', () => {
  it.each([
    [25, 'P0'],
    [16, 'P0'],
    [15.999, 'P1'],
    [10, 'P1'],
    [9.999, 'P2'],
    [5, 'P2'],
    [4.999, 'P3'],
    [1, 'P3'],
  ] as const)('score %d → %s', (score, tier) => {
    expect(tierFor(score, thresholds)).toBe(tier);
  });

  it('does not drop a tier on floating-point noise at a threshold', () => {
    const score = (1 - 0.9) * 100; // 10 in real arithmetic, 9.999999999999998 in floats
    expect(score).toBeLessThan(10);
    expect(tierFor(score, thresholds)).toBe('P1');
    expect(tierFor(10 - 1e-12, thresholds)).toBe('P1');
  });

  it('decides on the unrounded score: 9.96 is P2 even though it displays as "10.0" (decisions.md)', () => {
    expect((9.96).toFixed(1)).toBe('10.0');
    expect(tierFor(9.96, thresholds)).toBe('P2');
  });
});

describe('applySafetyFloor (03 §1.3)', () => {
  const low: ImpactRatings = {
    revenue: 1,
    usersAffected: 1,
    dataIntegrity: 1,
    regulatory: 1,
    reputation: 1,
  };

  it.each(['revenue', 'dataIntegrity', 'regulatory'] as const)(
    '%s at the floor lifts P3 to P1 and records it',
    (dimension) => {
      expect(applySafetyFloor('P3', { ...low, [dimension]: 5 }, 5)).toEqual({
        tier: 'P1',
        override: { rule: 'floorP1IfImpact', dimensions: [dimension], from: 'P3', to: 'P1' },
      });
    },
  );

  it('lifts P2 to P1 too', () => {
    expect(applySafetyFloor('P2', { ...low, revenue: 5 }, 5).tier).toBe('P1');
  });

  it.each(['usersAffected', 'reputation'] as const)(
    '%s at the floor does not lift',
    (dimension) => {
      expect(applySafetyFloor('P3', { ...low, [dimension]: 5 }, 5)).toEqual({ tier: 'P3' });
    },
  );

  it.each(['P0', 'P1'] as const)('records nothing when the tier is already %s', (tier) => {
    expect(applySafetyFloor(tier, { ...low, revenue: 5 }, 5)).toEqual({ tier });
  });

  it('records every triggering dimension', () => {
    expect(
      applySafetyFloor('P3', { ...low, revenue: 5, regulatory: 5 }, 5).override?.dimensions,
    ).toEqual(['revenue', 'regulatory']);
  });

  it('uses the configured floor value', () => {
    expect(applySafetyFloor('P3', { ...low, revenue: 4 }, 4).tier).toBe('P1');
    expect(applySafetyFloor('P3', { ...low, revenue: 4 }, 5).tier).toBe('P3');
  });

  it('triggers at or above the floor: floor 4, revenue 5 → P1 (decisions.md)', () => {
    expect(applySafetyFloor('P3', { ...low, revenue: 5 }, 4)).toEqual({
      tier: 'P1',
      override: { rule: 'floorP1IfImpact', dimensions: ['revenue'], from: 'P3', to: 'P1' },
    });
  });
});

describe('CADENCE (03 §1.4)', () => {
  it('matches the table', () => {
    expect(CADENCE).toEqual({
      P0: { runs: 'Every PR + post-deploy smoke', failurePolicy: 'Blocks merge and deploy' },
      P1: {
        runs: 'PRs that touch the feature (via `select`) + nightly',
        failurePolicy: 'Blocks merge when selected',
      },
      P2: { runs: 'Nightly', failurePolicy: 'Ticket created, no block' },
      P3: { runs: 'Weekly (or before a major release)', failurePolicy: 'Reviewed weekly' },
    });
  });
});
