import { describe, expect, it } from 'vitest';
import { buildDashboardProject, type DashboardInput } from '../../../src/core/dashboard/model.js';
import { base, data, flaky, ok, type Plan, red } from '../report/monthly-fixtures.js';

// Two weeks on main before 2026-12-15. Previous 7 days: P1 green, P2 red, P3 green (24 h to green).
// Last 7 days: C1 (pay flaky, still green), C2 red, C3 green 12 h later, C4 green.
const RUNS: [string, string, Plan, string | null][] = [
  ['P1', '2026-12-02T10:00:00.000Z', base(), 'main'],
  ['P2', '2026-12-04T10:00:00.000Z', base({ login: red }), 'main'],
  ['P3', '2026-12-05T10:00:00.000Z', base(), 'main'],
  ['C1', '2026-12-09T10:00:00.000Z', base({ pay: flaky }), 'main'],
  ['C2', '2026-12-10T10:00:00.000Z', base({ create: red }), 'main'],
  ['C3', '2026-12-10T22:00:00.000Z', base(), 'main'],
  ['C4', '2026-12-12T10:00:00.000Z', base({ delete: ok }), 'main'],
];

const input = (over: Partial<DashboardInput> = {}): DashboardInput => ({
  projectName: 'demo-shop',
  generatedAt: '2026-12-15T00:00:00.000Z',
  config: { minRuns: 3, investigateRate: 0.05, quarantineRate: 0.15 },
  data: data(RUNS),
  features: [
    { id: 'checkout', name: 'Checkout', tier: 'P0', testIds: ['pay', 'login'] },
    { id: 'search', name: 'Search', tier: null, testIds: [] },
  ],
  ...over,
});

describe('buildDashboardProject (03 §4.5)', () => {
  const p = buildDashboardProject(input());
  const period = (key: string) => {
    const found = p.periods.find((x) => x.key === key);
    if (!found) throw new Error(key);
    return found;
  };

  it('has the project, its features with tiers, and the four periods', () => {
    expect(p.name).toBe('demo-shop');
    expect(p.features).toEqual(input().features);
    expect(p.runCount).toBe(7);
    expect(p.firstRun).toBe('2026-12-02T10:00:00.000Z');
    expect(p.periods.map((x) => [x.key, x.label])).toEqual([
      ['7d', 'vs previous 7 days'],
      ['30d', 'vs previous 30 days'],
      ['90d', 'vs previous 90 days'],
      ['all', 'since the first run'],
    ]);
  });

  it('compares the last 7 days with the 7 before (03 §4.3 definitions)', () => {
    // Pass rate: C1..C4 = 1, 0.8, 1, 1 -> 95.0%; P1..P3 = 1, 0.8, 1 -> 93.3%.
    // Flake rate: 1 flaky of 20 test runs (5 tests x 4) vs 0 of 15.
    // Time to green on main: 12 h (C2 -> C3) vs 24 h (P2 -> P3).
    expect(period('7d').cards.map((c) => ({ ...c, spark: undefined }))).toEqual([
      {
        key: 'passRate',
        label: 'Pass rate',
        value: '95.0%',
        previous: '93.3%',
        change: '+1.7 points',
        trend: 'better',
        spark: undefined,
      },
      {
        key: 'flakeRate',
        label: 'Flake rate',
        value: '5.0%',
        previous: '0.0%',
        change: '+5.0 points',
        trend: 'worse',
        spark: undefined,
      },
      {
        key: 'runs',
        label: 'Runs',
        value: '4',
        previous: '3',
        change: '+1',
        trend: null,
        spark: undefined,
      },
      {
        key: 'timeToGreen',
        label: 'Mean time to green',
        value: '12.0 h',
        previous: '24.0 h',
        change: '-12.0 h',
        trend: 'better',
        spark: undefined,
      },
    ]);
  });

  it('draws one sparkline point per day for 7d; days without runs are gaps', () => {
    const spark = Object.fromEntries(period('7d').cards.map((c) => [c.key, c.spark]));
    expect(spark).toEqual({
      passRate: [null, 1, 0.9, null, 1, null, null],
      // Per day every test counts, also with fewer than minRuns runs (a trend, not the card number).
      flakeRate: [null, 0.2, 0, null, 0, null, null],
      runs: [0, 1, 2, 0, 1, 0, 0],
      timeToGreen: [null, null, 12, null, null, null, null],
    });
    expect(period('30d').cards[2]?.spark).toHaveLength(30);
    expect(period('90d').cards[2]?.spark).toHaveLength(90);
  });

  it('all: since the first run, no previous period, at most 90 points', () => {
    const all = period('all');
    expect(all.cards.map((c) => [c.value, c.previous, c.change, c.trend])).toEqual([
      ['94.3%', null, null, null],
      ['2.9%', null, null, null],
      ['7', null, null, null],
      ['18.0 h', null, null, null],
    ]);
    expect(all.cards[2]?.spark).toHaveLength(13);
    expect(all.cards[2]?.spark.reduce((a, b) => (a ?? 0) + (b ?? 0), 0)).toBe(7);
  });

  it('no runs in the previous period: every change is n/a, runs too (as monthly)', () => {
    expect(period('30d').cards.map((c) => [c.previous, c.change, c.trend])).toEqual([
      ['n/a', 'n/a', null],
      ['n/a', 'n/a', null],
      ['0', 'n/a', null],
      ['n/a', 'n/a', null],
    ]);
  });

  it('a change of zero is "same"; runs are never judged', () => {
    const flat: typeof RUNS = [
      ['A', '2026-12-04T10:00:00.000Z', base(), 'main'],
      ['B', '2026-12-10T10:00:00.000Z', base(), 'main'],
    ];
    const cards = buildDashboardProject(input({ data: data(flat) })).periods[0]?.cards ?? [];
    expect(cards.map((c) => [c.change, c.trend])).toEqual([
      ['0.0 points', 'same'],
      ['n/a', null], // too few runs per test for a flake rate
      ['0', null],
      ['n/a', null], // main never went red
    ]);
  });

  it('without branches or runs, the numbers are n/a', () => {
    const noBranch = RUNS.map(([id, at, plan]) => [id, at, plan, null] as (typeof RUNS)[number]);
    const ttg = buildDashboardProject(input({ data: data(noBranch) })).periods[0]?.cards[3];
    expect([ttg?.value, ttg?.change]).toEqual(['n/a', 'n/a']);

    const empty = buildDashboardProject(input({ data: data([]) }));
    expect(empty.runCount).toBe(0);
    expect(empty.firstRun).toBeNull();
    const all = empty.periods[3];
    expect(all?.label).toBe('no runs yet');
    expect(all?.cards.map((c) => c.value)).toEqual(['n/a', 'n/a', '0', 'n/a']);
    expect(all?.cards[0]?.spark).toEqual([]);
  });

  describe('details behind each card and feature (Earl, 2026-12-25)', () => {
    const d = period('7d').details;

    it('lists the tests in the period with their pass and flake rates, flakiest first', () => {
      expect(d.tests.map((t) => [t.id, t.runs, t.passed, t.flakyRuns])).toEqual([
        ['pay', 4, 4, 1],
        ['create', 4, 3, 0],
        ['delete', 4, 4, 0],
        ['legacy', 4, 4, 0],
        ['login', 4, 4, 0],
      ]);
      expect(d.tests[0]).toMatchObject({
        title: 'pay',
        file: 'tests/pay.spec.ts',
        tier: 'P0',
        passRate: 1,
        flakeRate: 0.25,
        status: 'quarantine',
      });
    });

    it('lists the runs newest first, each with passed of executed', () => {
      expect(d.runTotal).toBe(4);
      expect(d.runs.map((r) => [r.id, r.passed, r.executed, r.branch, r.commit])).toEqual([
        ['C4', 5, 5, 'main', 'sha-C4'],
        ['C3', 5, 5, 'main', 'sha-C3'],
        ['C2', 4, 5, 'main', 'sha-C2'],
        ['C1', 5, 5, 'main', 'sha-C1'],
      ]);
    });

    it('lists the red-to-green episodes on main that ended in the period, newest first', () => {
      expect(d.episodes).toEqual([
        {
          start: '2026-12-10T10:00:00.000Z',
          end: '2026-12-10T22:00:00.000Z',
          hours: 12,
          red: ['create'],
          runUrl: null,
        },
      ]);
      expect(period('all').details.episodes.map((e) => e.hours)).toEqual([12, 24]);
    });

    it('shows main still red as an open episode', () => {
      const still = buildDashboardProject(
        input({
          data: data([...RUNS, ['C5', '2026-12-13T10:00:00.000Z', base({ pay: red }), 'main']]),
        }),
      );
      expect(still.periods[0]?.details.episodes[0]).toEqual({
        start: '2026-12-13T10:00:00.000Z',
        end: null,
        hours: null,
        red: ['pay'],
        runUrl: null,
      });
    });

    it('keeps the 50 newest runs, with the total', () => {
      const many: typeof RUNS = Array.from({ length: 60 }, (_, i) => [
        `R${String(i)}`,
        new Date(Date.parse('2026-12-14T00:00:00.000Z') - i * 60_000).toISOString(),
        base(),
        'main',
      ]);
      const all = buildDashboardProject(input({ data: data(many) })).periods[3]?.details;
      expect(all?.runTotal).toBe(60);
      expect(all?.runs.length).toBe(50);
      expect(all?.runs[0]?.id).toBe('R0');
    });
  });

  describe('why and what to do, for each test (Earl, 2026-12-25)', () => {
    const t = (id: string) => {
      const found = period('7d').details.tests.find((x) => x.id === id);
      if (!found) throw new Error(id);
      return found;
    };

    it('a flaky test: the count, the rule that gave its status, the failure type and the fix', () => {
      expect(t('pay').why).toEqual([
        'Flaky in 1 of 4 runs (25.0%): 1 failed, then passed on a retry.',
        'Rule: investigate at 5.0% or more, quarantine at 15.0% or more, once it has 3 runs. 25.0% is quarantine.',
        'It is a P0 test, so it is listed first in the flaky report.',
        expect.stringMatching(/^Failure type: unknown \(.+\)$/),
      ]);
      expect(t('pay').todo[0]).toBe(
        'Quarantine it: keep it out of the checks that block a merge until it is fixed, and fix it soon.',
      );
      expect(t('pay').todo).toHaveLength(2); // plus the fix hint for the failure type
      expect(t('pay').flakes).toEqual([
        { startedAt: '2026-12-09T10:00:00.000Z', commit: 'sha-C1' },
      ]);
    });

    it('a test that failed for real is not called flaky', () => {
      expect(t('create').why).toEqual([
        'Never flaky in 4 runs.',
        'Failed in 1 of 4 runs, on the retry too: a real failure, not flakiness.',
      ]);
      expect(t('create').todo).toEqual([
        'Open the failing runs below the cards (Runs): the product or the test is broken there.',
      ]);
    });

    it('a healthy test says so', () => {
      expect(t('login').why).toEqual(['Never flaky in 4 runs.', 'Passed in every run.']);
      expect(t('login').todo).toEqual(['Nothing to do.']);
      expect(t('login').flakes).toEqual([]);
    });

    it('a test with too few runs has no status yet', () => {
      const few = buildDashboardProject(
        input({ config: { minRuns: 9, investigateRate: 0.05, quarantineRate: 0.15 } }),
      );
      expect(few.periods[0]?.details.tests.find((x) => x.id === 'login')?.why[0]).toBe(
        'Ran in 4 runs; it needs 9 before it gets a status.',
      );
    });
  });

  describe('runs and red stretches open too (Earl, 2026-12-25)', () => {
    const d = period('7d').details;
    const run = (id: string) => d.runs.find((r) => r.id === id);

    it('a run lists its failed and flaky tests with attempts and error; a green run has none', () => {
      expect(run('C2')?.problems).toEqual([
        {
          title: 'create',
          file: 'tests/create.spec.ts',
          outcome: 'failed',
          attempts: 2,
          error: null,
        },
      ]);
      expect(run('C1')?.problems).toEqual([
        { title: 'pay', file: 'tests/pay.spec.ts', outcome: 'flaky', attempts: 2, error: null },
      ]);
      expect(run('C4')?.problems).toEqual([]);
    });

    it('a red stretch names the tests that turned main red', () => {
      expect(d.episodes[0]?.red).toEqual(['create']);
    });
  });

  it('a run lists failed tests before flaky ones, with the first error; flaky runs newest first', () => {
    const d = data([
      ...RUNS,
      ['C5', '2026-12-13T10:00:00.000Z', base({ pay: flaky, create: red, delete: flaky }), 'main'],
    ]);
    for (const a of d.attempts)
      if (a.status === 'failed' && a.testId !== 'legacy') a.errorMessage = `boom ${a.runId}`;
    const p7 = buildDashboardProject(input({ data: d })).periods[0]?.details;
    expect(p7?.runs[0]?.problems.map((x) => [x.title, x.outcome, x.error])).toEqual([
      ['create', 'failed', 'boom C5'],
      ['delete', 'flaky', 'boom C5'],
      ['pay', 'flaky', 'boom C5'],
    ]);
    const pay = p7?.tests.find((t) => t.id === 'pay');
    expect(pay?.flakes.map((f) => f.commit)).toEqual(['sha-C5', 'sha-C1']);
    expect(pay?.lastError).toBe('boom C5');
  });

  it('links each run to its CI job and, on GitHub, its commit; only http(s) links (Earl, 2026-12-25)', () => {
    const d = data(RUNS);
    for (const r of d.runs) r.ciUrl = `https://github.com/acme/shop/actions/runs/${r.id}`;
    const c2 = d.runs.find((r) => r.id === 'C2');
    if (c2) c2.commitSha = '0123456789abcdef';
    const c4 = d.runs.find((r) => r.id === 'C4');
    if (c4) c4.ciUrl = 'javascript:alert(1)';
    const p7 = buildDashboardProject(input({ data: d })).periods[0]?.details;
    const run = (id: string) => p7?.runs.find((r) => r.id === id);
    expect(run('C2')).toMatchObject({
      commit: '0123456',
      ciUrl: 'https://github.com/acme/shop/actions/runs/C2',
      commitUrl: 'https://github.com/acme/shop/commit/0123456789abcdef',
    });
    expect(run('C4')).toMatchObject({ ciUrl: null, commitUrl: null });
    expect(p7?.episodes[0]?.runUrl).toBe('https://github.com/acme/shop/actions/runs/C2');
  });
});
