import { describe, expect, it } from 'vitest';
import { buildAuditModel } from '../../../src/core/report/model.js';
import { buildFlakeModel } from '../../../src/core/report/flake.js';
import { assessment, input, settings } from './fixtures.js';
import { flakeInput, flakeTest } from './flake-fixtures.js';

const floor = {
  impact: { revenue: 2, usersAffected: 1, dataIntegrity: 5, regulatory: 3, reputation: 1 },
  overrides: [
    {
      rule: 'floorP1IfImpact' as const,
      dimensions: ['dataIntegrity' as const],
      from: 'P3' as const,
      to: 'P1' as const,
    },
  ],
};

// Sorted as assessProject returns them: tier, then score descending.
const demo = [
  assessment('checkout', 'P0', 18.9, 3),
  assessment('admin', 'P1', 4.2, 1, floor),
  assessment('login', 'P2', 9.48, 1),
  assessment('search', 'P3', 4.05, 5),
];

describe('buildAuditModel: executive summary (03 §4.1 §1)', () => {
  const { summary } = buildAuditModel(input(demo));

  it('has five bullets from the numbers', () => {
    expect(summary).toEqual([
      '4 features assessed: 1 P0, 1 P1, 1 P2, 1 P3 (2 need PR-level automation).',
      'Top risks: checkout (P0, 18.9), admin (P1, 4.2, raised from P3: Data integrity is rated 5), login (P2, 9.5).',
      'Fully tested: P0 0 of 1, P1 1 of 1, P2 1 of 1, P3 0 of 1.',
      'P0/P1 coverage gaps: checkout (some paths have no tests).',
      'First 2 weeks: automate P0 features in this order: checkout.',
    ]);
  });

  it('never has more than five bullets', () => {
    const many = Array.from({ length: 12 }, (_, i) => assessment(`f${String(i)}`, 'P0', 20 - i, 5));
    expect(buildAuditModel(input(many)).summary.length).toBeLessThanOrEqual(5);
  });

  it('says n/a for an empty tier and uses the singular for one feature', () => {
    const [first, , third] = buildAuditModel(input([assessment('only', 'P2', 6)])).summary;
    expect(first).toBe('1 feature assessed: 0 P0, 0 P1, 1 P2, 0 P3 (0 need PR-level automation).');
    expect(third).toBe('Fully tested: P2 1 of 1.');
  });

  it('without P0, points the first 2 weeks at P1 gaps, or says there are none', () => {
    const withGap = buildAuditModel(input([assessment('a', 'P1', 12, 5)])).summary;
    expect(withGap.at(-1)).toBe('First 2 weeks: no P0 features; close the P1 coverage gaps: a.');
    const noGap = buildAuditModel(input([assessment('a', 'P1', 12, 1)])).summary;
    expect(noGap.at(-1)).toBe('First 2 weeks: no P0 features and no P1 coverage gaps.');
  });
});

describe('buildAuditModel: coverage by tier (03 §4.3)', () => {
  it('counts features with coverageGap = 1 over features in the tier', () => {
    const model = buildAuditModel(
      input([
        assessment('a', 'P0', 20, 1),
        assessment('b', 'P0', 19, 3),
        assessment('c', 'P0', 18, 1),
        assessment('d', 'P3', 1, 5),
      ]),
    );
    expect(model.coverageByTier).toEqual({
      P0: { covered: 2, total: 3 },
      P1: { covered: 0, total: 0 },
      P2: { covered: 0, total: 0 },
      P3: { covered: 0, total: 1 },
    });
    expect(model.summary[2]).toBe('Fully tested: P0 2 of 3, P3 0 of 1.');
  });
});

describe('buildAuditModel: tier table (03 §4.1 §3)', () => {
  it('keeps the sorted order, names, cadence, and the notes in plain words', () => {
    const { tierTable } = buildAuditModel(input(demo));
    expect(tierTable.map((r) => r.featureId)).toEqual(['checkout', 'admin', 'login', 'search']);
    expect(tierTable[0]).toEqual({
      featureId: 'checkout',
      name: 'Name of checkout',
      score: 18.9,
      tier: 'P0',
      cadence: 'Every PR + post-deploy smoke',
      raised: null,
      notes: [],
    });
    expect(tierTable[1]?.raised).toBe('Raised from P3: Data integrity is rated 5.');
  });

  it('falls back to the id when a name is missing', () => {
    const model = buildAuditModel(input([assessment('x', 'P3', 1)], { featureNames: {} }));
    expect(model.tierTable[0]?.name).toBe('x');
  });
});

describe('buildAuditModel: coverage gaps (03 §4.1 §4)', () => {
  it('lists only P0/P1 features with coverageGap ≥ 3', () => {
    const model = buildAuditModel(
      input([
        assessment('p0-gap5', 'P0', 20, 5),
        assessment('p0-gap3', 'P0', 19, 3),
        assessment('p0-ok', 'P0', 18, 1),
        assessment('p1-gap3', 'P1', 12, 3),
        assessment('p1-ok', 'P1', 11, 1),
        assessment('p2-gap5', 'P2', 6, 5),
        assessment('p3-gap5', 'P3', 1, 5),
      ]),
    );
    expect(model.coverageGaps).toEqual([
      {
        featureId: 'p0-gap5',
        name: 'Name of p0-gap5',
        tier: 'P0',
        coverageGap: 5,
        meaning: 'no matching tests',
      },
      {
        featureId: 'p0-gap3',
        name: 'Name of p0-gap3',
        tier: 'P0',
        coverageGap: 3,
        meaning: 'some paths have no tests',
      },
      {
        featureId: 'p1-gap3',
        name: 'Name of p1-gap3',
        tier: 'P1',
        coverageGap: 3,
        meaning: 'some paths have no tests',
      },
    ]);
  });
});

describe('buildAuditModel: recommended plan (03 §4.1 §6)', () => {
  it('orders P0 features by worst coverage first, then score', () => {
    const model = buildAuditModel(
      input([
        assessment('covered-high', 'P0', 24, 1),
        assessment('partial', 'P0', 22, 3),
        assessment('untested-low', 'P0', 17, 5),
        assessment('untested-high', 'P0', 21, 5),
        assessment('p1', 'P1', 12, 5),
      ]),
    );
    expect(model.plan.map((p) => p.featureId)).toEqual([
      'untested-high',
      'untested-low',
      'partial',
      'covered-high',
    ]);
    expect(model.plan[0]).toEqual({
      featureId: 'untested-high',
      name: 'Name of untested-high',
      score: 21,
      coverageGap: 5,
    });
    expect(model.summary.at(-1)).toBe(
      'First 2 weeks: automate P0 features in this order: untested-high, untested-low, partial, covered-high.',
    );
  });

  it('is empty without P0 features', () => {
    expect(buildAuditModel(input([assessment('a', 'P1', 12)])).plan).toEqual([]);
  });
});

describe('buildAuditModel: method appendix and data notes (03 §4.1 §7, §4.3)', () => {
  const model = buildAuditModel(
    input(demo, {
      warnings: [
        { featureId: 'admin', message: 'churn unknown: no mapping globs' },
        { message: 'shallow clone: churn incomplete, use fetch-depth: 0' },
      ],
    }),
  );

  it('copies weights, thresholds, floor and churn window', () => {
    expect(model.appendix).toMatchObject({
      impactWeights: settings.impactWeights,
      likelihoodWeights: settings.likelihoodWeights,
      tierThresholds: settings.tierThresholds,
      floorP1IfImpact: 5,
      churnWindowDays: 90,
    });
  });

  it('has the four metric definitions from 03 §4.3', () => {
    expect(model.appendix.metrics).toEqual([
      {
        metric: 'Pass rate',
        definition:
          'per run, the share of tests whose last attempt passed (skipped tests left out), averaged over the runs',
      },
      {
        metric: 'Flake rate (suite)',
        definition: 'runs in which a test was flaky, over all test runs',
      },
      {
        metric: 'Fully tested (by tier)',
        definition:
          'features in the tier whose every path has tests, over the features in the tier',
      },
      {
        metric: 'Mean time to green',
        definition:
          'average time from the first failing run on main to the next run where everything passes',
      },
    ]);
  });

  it('turns warnings into data notes in plain words, named by feature, and beside the feature', () => {
    expect(model.dataNotes).toEqual([
      'Name of admin: code churn unknown: no source files are mapped to this feature, so churn counts as 1 (the lowest).',
      'code churn may be too low: the git history is incomplete (a shallow clone).',
    ]);
    expect(model.tierTable.find((r) => r.featureId === 'admin')?.notes).toEqual([
      'code churn unknown: no source files are mapped to this feature, so churn counts as 1 (the lowest).',
    ]);
  });

  it('passes project name and time through', () => {
    expect(model.projectName).toBe('demo-shop');
    expect(model.generatedAt).toBe('2026-12-19T00:00:00.000Z');
  });
});

describe('buildAuditModel: risk matrix (03 §4.1 §2)', () => {
  it('numbers the features in tier-table order and puts each in a 1–5 cell, half up', () => {
    const m = buildAuditModel(
      input([
        { ...assessment('checkout', 'P0', 18.9), impact: 4.5, likelihood: 4.2 },
        { ...assessment('admin', 'P1', 4.2, 1, floor), impact: 2.45, likelihood: 1 },
        { ...assessment('search', 'P3', 4.05), impact: 1, likelihood: 4.05 },
      ]),
    );
    expect(m.matrix).toEqual([
      {
        n: 1,
        featureId: 'checkout',
        name: 'Name of checkout',
        tier: 'P0',
        impact: 4.5,
        likelihood: 4.2,
        cell: { impact: 5, likelihood: 4 },
      },
      {
        n: 2,
        featureId: 'admin',
        name: 'Name of admin',
        tier: 'P1',
        impact: 2.45,
        likelihood: 1,
        cell: { impact: 2, likelihood: 1 },
      },
      {
        n: 3,
        featureId: 'search',
        name: 'Name of search',
        tier: 'P3',
        impact: 1,
        likelihood: 4.05,
        cell: { impact: 1, likelihood: 4 },
      },
    ]);
  });
});

describe('buildAuditModel: existing suite health (03 §4.1 §5; Earl, 2026-12-25)', () => {
  it('is null without ingested results, so the section is left out', () => {
    expect(buildAuditModel(input([assessment('a', 'P0', 20)])).suiteHealth).toBeNull();
  });

  it('has the pass rate line, the flake summary, at most 10 flaky tests (escalated first) and slow tests', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      flakeTest({
        testId: `t${String(i)}`,
        runs: 20,
        flakyRuns: 4,
        flakeRate: 0.2,
        wilson: 0.08,
        status: 'quarantine',
      }),
    );
    const base = flakeInput();
    const flake = buildFlakeModel({ ...base, report: { ...base.report, ranked: many } });
    const s = buildAuditModel(
      input([assessment('a', 'P0', 20)], {
        suite: { windowDays: 30, runs: 60, passRate: 0.988, flake },
      }),
    ).suiteHealth;
    expect(s?.summary[0]).toBe('Pass rate 98.8% over 60 runs in the last 30 days.');
    expect(s?.summary.slice(1)).toEqual(flake.summary);
    expect(s?.top).toHaveLength(10);
    expect(s?.top[0]).toEqual(flake.escalations[0]);
    expect(s?.slow).toEqual(flake.slow);
  });
});
