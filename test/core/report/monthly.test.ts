import { describe, expect, it } from 'vitest';
import { buildMonthlyModel } from '../../../src/core/report/monthly.js';
import { base, data, input, label, ok, type Plan, red, RUNS } from './monthly-fixtures.js';

describe('buildMonthlyModel (03 §4.2, §4.3; decisions M1–M8)', () => {
  const m = buildMonthlyModel(input());

  it('compares this month with last month (M2, M4, M5)', () => {
    // Pass rate: N1 6/6, N2 4/5, N3 5/5, N4 4/5; S1 executes nothing and is left out: 0.9.
    // Flake rate: 2 flaky of 20 runs (search and skipme have too few) vs 3 of 24.
    // Time to green on main: N2 red, N3 green: 120 h. S1 is not on main.
    expect(m.summary).toEqual([
      { metric: 'Runs', now: '5', last: '4', change: '+1' },
      { metric: 'Pass rate', now: '90.0%', last: '100.0%', change: '-10.0 points' },
      { metric: 'Suite flake rate', now: '10.0%', last: '12.5%', change: '-2.5 points' },
      { metric: 'Flaky tests', now: '2', last: '3', change: '-1' },
      { metric: 'Mean time to green (main)', now: '120.0 h', last: 'n/a', change: 'n/a' },
    ]);
    expect(m.openRed).toEqual({ since: '2026-11-20T10:00:00.000Z' });
    expect(m.timeToGreenNote).toBeNull();
  });

  it('sorts tests into new, fixed, still flaky and not enough runs (M3)', () => {
    const t = (rows: { test: string }[]) => rows.map((r) => r.test);
    expect(t(m.changes.new)).toEqual([label('pay')]);
    expect(t(m.changes.still)).toEqual([label('create')]);
    expect(t(m.changes.fixed)).toEqual([label('delete')]);
    expect(t(m.changes.unclear)).toEqual([label('search')]);
    expect(m.changes.fixed[0]).toEqual({
      test: label('delete'),
      tier: 'P1',
      last: '1/4',
      now: '0/4',
    });
    expect(m.changes.unclear[0]).toEqual({
      test: label('search'),
      tier: 'P2',
      last: '1/4',
      now: '0/1',
    });
  });

  it('escalates flaky P0s and P0s failing in their last run (M7)', () => {
    expect(m.escalations).toEqual([
      { test: label('pay'), reason: 'flaky this month (quarantine, 1/4)' },
      { test: label('login'), reason: 'its final attempt failed in its last run this month' },
    ]);
  });

  it('groups the added specs by tier, unmapped last (M6)', () => {
    expect(m.coverage).toEqual([
      { tier: 'P0', files: ['tests/pay.spec.ts'] },
      { tier: null, files: ['tests/x.spec.ts'] },
    ]);
    expect(buildMonthlyModel(input({ addedSpecs: null })).coverage).toBeNull();
  });

  it('builds the focus list from the numbers, at most 5 (M8)', () => {
    expect(m.focus).toEqual([
      `Escalated P0: ${label('pay')}: flaky this month (quarantine, 1/4).`,
      `Escalated P0: ${label('login')}: its final attempt failed in its last run this month.`,
      `Quarantine: ${label('create')}.`,
      'Coverage gap: Refunds (P1): no tests match the feature.',
    ]);
    const quiet = buildMonthlyModel(
      input({
        data: data(RUNS.map(([id, at, , b]) => [id, at, base({ search: ok }), b])),
        gaps: [],
      }),
    );
    expect(quiet.focus).toEqual(['No open items: keep the cadence.']);
    expect(quiet.openRed).toBeNull();
  });

  it('says n/a when last month has no runs or no run has a branch (M2, M5)', () => {
    const noBranch = RUNS.filter(([id]) => id.startsWith('N')).map(
      ([id, at, plan]) => [id, at, plan, null] as [string, string, Plan, null],
    );
    const n = buildMonthlyModel(input({ data: data(noBranch) }));
    expect(n.summary[0]).toEqual({ metric: 'Runs', now: '4', last: '0', change: 'n/a' });
    expect(n.summary[1]).toEqual({ metric: 'Pass rate', now: '90.0%', last: 'n/a', change: 'n/a' });
    expect(n.summary[4]?.now).toBe('n/a');
    expect(n.timeToGreenNote).toBe('n/a: the reports carry no branch');
    expect(n.openRed).toBeNull();
  });

  it('counts an episode that started last month and ends this month', () => {
    const runs = RUNS.map(([id, at, plan, b]) =>
      id === 'L4' ? ([id, at, { ...plan, login: red }, b] as const) : ([id, at, plan, b] as const),
    ) as [string, string, Plan, string][];
    // L4 red (10-20 10:00) -> N1 green (11-05 10:00) = 384 h; N2 -> N3 = 120 h: mean 252 h.
    expect(buildMonthlyModel(input({ data: data(runs) })).summary[4]?.now).toBe('252.0 h');
  });
});
