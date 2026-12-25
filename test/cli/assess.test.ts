import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeTemplates } from '../../src/adapters/config-file.js';
import { assessProject, NO_FEATURES, renderTable, sortAssessments } from '../../src/cli/assess.js';
import { CADENCE } from '../../src/core/risk/tiers.js';
import type { RiskAssessment, Tier } from '../../src/core/risk/types.js';

function assessment(
  featureId: string,
  tier: Tier,
  score: number,
  extra: Partial<RiskAssessment> = {},
): RiskAssessment {
  return {
    featureId,
    impact: 2,
    likelihood: score / 2,
    score,
    tier,
    cadence: CADENCE[tier],
    inputs: {
      impact: { revenue: 1, usersAffected: 1, dataIntegrity: 1, regulatory: 1, reputation: 1 },
      signals: { churn: 1, defectHistory: 1, complexity: 1, coverageGap: 1 },
      churnLines: 0,
      overrides: [],
    },
    ...extra,
  };
}

describe('sortAssessments', () => {
  it('sorts by tier, then score descending, then id', () => {
    const sorted = sortAssessments([
      assessment('p3', 'P3', 4),
      assessment('p1-low', 'P1', 3.6),
      assessment('p0', 'P0', 17),
      assessment('p1-b', 'P1', 12),
      assessment('p1-a', 'P1', 12),
    ]);
    expect(sorted.map((a) => a.featureId)).toEqual(['p0', 'p1-a', 'p1-b', 'p1-low', 'p3']);
  });

  it('does not mutate its input', () => {
    const input = [assessment('b', 'P3', 1), assessment('a', 'P0', 20)];
    sortAssessments(input);
    expect(input.map((a) => a.featureId)).toEqual(['b', 'a']);
  });
});

describe('renderTable', () => {
  const rows = [
    assessment('checkout', 'P0', 17.325, { impact: 4.5, likelihood: 3.85 }),
    assessment('webhook', 'P1', 3.6, {
      inputs: {
        ...assessment('x', 'P1', 1).inputs,
        overrides: [
          { rule: 'floorP1IfImpact', dimensions: ['revenue', 'regulatory'], from: 'P3', to: 'P1' },
        ],
      },
    }),
    assessment('almost-ten', 'P2', 9.96),
  ];
  const lines = renderTable(rows).split('\n');

  it('has a header, a rule and one line per feature, padded into columns', () => {
    expect(lines[0]).toMatch(/^Feature\s+Impact\s+Likelihood\s+Score\s+Tier\s+Cadence\s+Override$/);
    expect(lines[1]).toMatch(/^-+( {2}-+){6}$/);
    expect(lines).toHaveLength(5);
    const tierColumn = lines[0]?.indexOf('Tier') ?? -1;
    for (const line of lines.slice(2))
      expect(line.slice(tierColumn, tierColumn + 2)).toMatch(/^P\d$/);
  });

  it('shows score to 1 decimal and impact/likelihood to 2', () => {
    expect(lines[2]).toMatch(
      /^checkout\s+4\.50\s+3\.85\s+17\.3\s+P0\s+Every PR \+ post-deploy smoke\s+-$/,
    );
  });

  it('shows 9.96 as 10.0 while the tier stays P2', () => {
    expect(lines[4]).toMatch(/\s10\.0\s+P2\s/);
  });

  it('notes overrides', () => {
    expect(lines[3]).toMatch(/P3 -> P1 \(revenue, regulatory\)$/);
  });

  it('has no trailing spaces', () => {
    for (const line of lines) expect(line).toBe(line.trimEnd());
  });
});

describe('no features yet (plug and play, Earl 2026-12-25)', () => {
  it('right after init: nothing to assess, no warnings, even without a tests folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'bake-verify-'));
    try {
      await mkdir(join(dir, '.git'));
      await writeTemplates(dir, { force: false });
      const r = await assessProject(join(dir, 'bake-verify.config.yaml'));
      expect(r.assessments).toEqual([]);
      expect(r.warnings).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('says how to get tiers instead of printing an empty table', () => {
    expect(renderTable([])).toBe(NO_FEATURES);
    expect(NO_FEATURES).toMatch(/features\.yaml/);
  });
});
