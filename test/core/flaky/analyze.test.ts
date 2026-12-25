import { describe, expect, it } from 'vitest';
import { analyzeFlakiness } from '../../../src/core/flaky/analyze.js';
import { CFG, makeInput, NOW } from './build.js';

const ids = (rows: { testId: string }[]) => rows.map((r) => r.testId);

/** n runs of test t on distinct SHAs; the runs listed in `flaky` fail once, then pass. */
function series(
  n: number,
  flaky: number[] = [],
  extra: Parameters<ReturnType<typeof makeInput>['test']>[1] = {},
) {
  const b = makeInput();
  b.test('t', extra);
  for (let i = 0; i < n; i++) {
    b.run(`r${String(i)}`);
    b.attempts(`r${String(i)}`, 't', flaky.includes(i) ? ['failed', 'passed'] : ['passed']);
  }
  return b.input;
}

describe('analyzeFlakiness', () => {
  it('reports 4 runs as insufficient data and ranks 5', () => {
    expect(ids(analyzeFlakiness(series(4, [0]), CFG, NOW).insufficient)).toEqual(['t']);
    const five = analyzeFlakiness(series(5, [0]), CFG, NOW);
    expect(five.insufficient).toEqual([]);
    expect(five.ranked[0]).toMatchObject({
      testId: 't',
      runs: 5,
      flakyRuns: 1,
      flakeRate: 0.2,
      status: 'quarantine',
    });
  });

  it('escalates P0 tests at investigate or above, and only those', () => {
    const report = (tier: 'P0' | 'P1', flaky: number[]) =>
      analyzeFlakiness(series(10, flaky, { tier }), CFG, NOW);
    expect(ids(report('P0', [0]).escalated)).toEqual(['t']);
    expect(report('P0', [0]).ranked).toEqual([]);
    expect(report('P0', []).escalated).toEqual([]);
    expect(report('P1', [0, 1, 2]).escalated).toEqual([]);
    expect(report('P1', [0, 1, 2]).ranked[0]).toMatchObject({
      status: 'quarantine',
      escalate: false,
    });
  });

  it('categorizes only the failed attempts of runs counted as flaky', () => {
    const b = makeInput();
    b.test('t');
    for (let i = 0; i < 5; i++) {
      b.run(`r${String(i)}`);
      b.attempts(`r${String(i)}`, 't', ['passed']);
    }
    b.run('flaky');
    b.attempts('flaky', 't', ['timedOut', 'failed', 'passed'], {
      errorMessage: 'Test timeout of 200ms exceeded.',
    });
    b.run('broken');
    b.attempts('broken', 't', ['failed'], { errorMessage: 'net::ERR_CONNECTION_RESET' });
    const [row] = analyzeFlakiness(b.input, CFG, NOW).ranked;
    expect(row).toMatchObject({
      flakyRuns: 1,
      category: 'timeout',
      categoryCounts: { timeout: 2 },
    });
    expect(row?.fixHint).toMatch(/wait/i);
  });

  it('has no category or hint for a test without flaky runs', () => {
    expect(analyzeFlakiness(series(5), CFG, NOW).ranked[0]).toMatchObject({
      status: 'stable',
      category: null,
      categoryCounts: {},
      fixHint: null,
    });
  });

  it('passes on detect warnings', () => {
    const b = makeInput();
    b.test('t');
    b.run('r1', 'a', null);
    expect(analyzeFlakiness(b.input, CFG, NOW).warnings).toEqual([
      '1 run has no start time and is left out of the flaky window',
    ]);
  });
});

describe('a month of synthetic results', () => {
  // 120 runs over 30 days (4 a day), each SHA run twice (push + re-run), plus one run older than
  // the window that would otherwise make "stable" a commit flake.
  const b = makeInput();
  const tests = [
    'stable',
    'rare',
    'locator-flaky',
    'timeout-flaky',
    'commit-flaky',
    'p0-flaky',
    'new',
  ];
  for (const id of tests) b.test(id, id === 'p0-flaky' ? { tier: 'P0' } : {});
  for (let i = 0; i < 120; i++) {
    const run = `run${String(i)}`;
    b.run(run, `sha${String(Math.floor(i / 2))}`, i / 4 + 0.1);
    const retry = (flaky: boolean, errorMessage: string, durationMs = 1000) => ({
      statuses: flaky ? (['failed', 'passed'] as const) : (['passed'] as const),
      errorMessage,
      durationMs,
    });
    const plan = {
      stable: retry(false, '', 1000 + (i % 5) * 10),
      rare: retry(i === 37, 'Error: something odd happened', 1200),
      'locator-flaky': retry(i % 20 === 3, "Error: strict mode violation: getByText('Pay')"),
      'commit-flaky': {
        statuses:
          Math.floor(i / 2) % 8 === 0 && i % 2 === 0
            ? (['failed'] as const)
            : (['passed'] as const),
        errorMessage: 'page.goto: net::ERR_CONNECTION_RESET',
        durationMs: 1000,
      },
      'p0-flaky': retry(i % 25 === 0, 'Error: expect(received).toBe(expected)'),
    };
    for (const [id, p] of Object.entries(plan)) b.attempts(run, id, [...p.statuses], p);
    b.attempts(run, 'timeout-flaky', i % 7 === 0 ? ['timedOut', 'passed'] : ['passed'], {
      errorMessage: 'Test timeout of 30000ms exceeded.',
      durationMs: 9000,
    });
    if (i < 3) b.attempts(run, 'new', ['passed']);
  }
  b.run('old', 'sha0', 31);
  b.attempts('old', 'stable', ['failed']);
  const report = analyzeFlakiness(b.input, CFG, NOW);
  const row = (id: string) => [...report.escalated, ...report.ranked].find((r) => r.testId === id);

  it('puts the flaky P0 test on top, then ranks by Wilson, and lists new tests apart', () => {
    expect(ids(report.escalated)).toEqual(['p0-flaky']);
    expect(ids(report.ranked)).toEqual([
      'timeout-flaky',
      'commit-flaky',
      'locator-flaky',
      'rare',
      'stable',
    ]);
    expect(ids(report.insufficient)).toEqual(['new']);
    expect(report.warnings).toEqual([]);
  });

  it('gives each test the expected counts, status and category', () => {
    expect(
      [...report.escalated, ...report.ranked].map((r) => [
        r.testId,
        r.flakyRuns,
        r.runs,
        r.status,
        r.category,
      ]),
    ).toEqual([
      ['p0-flaky', 5, 120, 'investigate', 'assertion'],
      ['timeout-flaky', 18, 120, 'quarantine', 'timeout'],
      ['commit-flaky', 8, 120, 'investigate', 'network'],
      ['locator-flaky', 6, 120, 'investigate', 'locator'],
      ['rare', 1, 120, 'stable', 'unknown'],
      ['stable', 0, 120, 'stable', null],
    ]);
    expect(row('commit-flaky')).toMatchObject({ commitFlakes: 8, retryFlakes: 0 });
    expect(row('timeout-flaky')).toMatchObject({ retryFlakes: 18, commitFlakes: 0 });
  });

  it('flags the slow timeout test against the suite median p95', () => {
    expect(report.suiteMedianP95Ms).toBe(1020);
    expect(row('timeout-flaky')).toMatchObject({
      p50Ms: 9000,
      p95Ms: 9000,
      slow: true,
      slowTimeout: true,
    });
    expect(row('stable')).toMatchObject({
      p50Ms: 1020,
      p95Ms: 1040,
      slow: false,
      slowTimeout: false,
    });
    expect(report.insufficient[0]).toMatchObject({ p95Ms: 1000, slow: false });
  });
});
