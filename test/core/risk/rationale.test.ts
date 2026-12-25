import { describe, expect, it } from 'vitest';
import { rationaleTemplate } from '../../../src/core/risk/rationale.js';
import { assessment } from '../report/fixtures.js';

const t = { p0: 16, p1: 10, p2: 5 };
const at = (
  tier: 'P0' | 'P1' | 'P2' | 'P3',
  score: number,
  impact: number,
  likelihood: number,
) => ({
  ...assessment('f', tier, score),
  impact,
  likelihood,
});

describe('rationaleTemplate (computed fallback for risk.rationale, 04 §1; Earl 2026-12-25)', () => {
  it('says "Why <tier>:" with the score, impact and likelihood rounded like the tables', () => {
    expect(rationaleTemplate(at('P0', 18.675, 4.5, 4.15), t)).toBe(
      'Why P0: score 18.7 from impact 4.5 and likelihood 4.2, at or above the P0 threshold 16.',
    );
    expect(rationaleTemplate(at('P1', 12, 4, 3), t)).toBe(
      'Why P1: score 12.0 from impact 4.0 and likelihood 3.0, at or above the P1 threshold 10 and below 16.',
    );
    expect(rationaleTemplate(at('P2', 9.96, 3.6, 2.77), t)).toBe(
      // 10.0 would read as P1: just under a threshold the score keeps two decimals.
      'Why P2: score 9.96 from impact 3.6 and likelihood 2.8, at or above the P2 threshold 5 and below 10.',
    );
    expect(rationaleTemplate(at('P3', 3, 1.5, 2), t)).toBe(
      'Why P3: score 3.0 from impact 1.5 and likelihood 2.0, below the P2 threshold 5.',
    );
  });

  it('says in plain words when the safety floor raised the tier', () => {
    const a = {
      ...assessment('admin', 'P1', 4.2, 1, {
        impact: { revenue: 2, usersAffected: 1, dataIntegrity: 5, regulatory: 3, reputation: 1 },
        overrides: [
          { rule: 'floorP1IfImpact', dimensions: ['dataIntegrity'], from: 'P3', to: 'P1' },
        ],
      }),
      impact: 2.1,
      likelihood: 2,
    };
    expect(rationaleTemplate(a, t)).toBe(
      'Why P1: score 4.2 from impact 2.1 and likelihood 2.0, which alone gives P3; raised to P1 because Data integrity is rated 5.',
    );
  });
});
