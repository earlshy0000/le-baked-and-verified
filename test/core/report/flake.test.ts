import { describe, expect, it } from 'vitest';
import { buildFlakeModel } from '../../../src/core/report/flake.js';
import { flakeInput } from './flake-fixtures.js';

describe('buildFlakeModel (03 §2.2–2.6, §4.3)', () => {
  const m = buildFlakeModel(flakeInput());

  it('summarizes the window, the suite flake rate and the statuses', () => {
    // Σ flakyRuns / Σ runs over the analysed tests (not insufficient): 8 / 130.
    expect(m.suiteFlakeRate).toBeCloseTo(8 / 130, 10);
    expect(m.counts).toEqual({
      escalated: 1,
      quarantine: 2,
      investigate: 1,
      stable: 1,
      insufficient: 1,
    });
    expect(m.summary).toEqual([
      '4 tests analysed over the last 30 days (130 runs); 1 more has fewer than 5 runs.',
      'Suite flake rate 6.2% (8 flaky of 130 test runs).',
      '2 to quarantine, 1 to investigate, 1 stable.',
      '1 flaky P0 test escalated: pay.',
    ]);
  });

  it('puts the escalations first, then the ranking by Wilson, each with its 03 §2.4 action', () => {
    expect(m.escalations.map((r) => r.test)).toEqual(['tests/pay.spec.ts › pay [chromium]']);
    expect(m.ranking.map((r) => [r.rank, r.status, r.flaky, r.rate, r.wilson])).toEqual([
      [1, 'quarantine', '4/30', '13.3%', '0.053'],
      [2, 'investigate', '1/30', '3.3%', '0.006'],
    ]);
    expect(m.ranking[0]?.action).toBe(
      'Quarantine (test.fixme or a tag-based quarantine project) and open a fix ticket.',
    );
    expect(m.ranking[1]?.action).toBe(
      'Open a ticket with the category and the failing runs as evidence.',
    );
    expect(m.escalations[0]?.action).toBe(
      'Escalate: a flaky P0 erodes trust in the gate. Quarantine (test.fixme or a tag-based quarantine project) and open a fix ticket.',
    );
  });

  it('counts the categories of the shown tests, with their fix hints', () => {
    expect(m.categories).toEqual([
      { category: 'locator', tests: 1, hint: 'Prefer getByRole/getByTestId.' },
      { category: 'timeout', tests: 1, hint: 'Wait on state, not time.' },
      { category: 'network', tests: 1, hint: 'Mock or retry the backend call.' },
    ]);
  });

  it('lists slow tests (p95 over 3× the suite median), marking slow + timeout', () => {
    expect(m.slow).toEqual([
      { test: 'tests/create.spec.ts › create [chromium]', p95: '31.0s', timeout: true },
    ]);
    expect(m.method.slowRule).toBe('p95 above 3 × the suite median p95 (2.0s)');
  });

  it('lists the tests with too few runs and keeps the data notes', () => {
    expect(m.insufficient).toEqual([{ test: 'tests/new.spec.ts › new [chromium]', runs: 2 }]);
    expect(m.dataNotes).toEqual(['admin: churn unknown', '2 reports had no commit']);
  });

  it('handles an empty window', () => {
    const empty = buildFlakeModel(
      flakeInput({
        report: {
          escalated: [],
          ranked: [],
          insufficient: [],
          suiteMedianP95Ms: null,
          warnings: [],
        },
      }),
    );
    expect(empty.summary[0]).toBe('0 tests analysed over the last 30 days (0 runs).');
    expect(empty.suiteFlakeRate).toBeNull();
    expect(empty.summary[1]).toBe('Suite flake rate n/a (no runs).');
    expect(empty.method.slowRule).toBe('p95 above 3 × the suite median p95 (n/a: no durations)');
  });
});
