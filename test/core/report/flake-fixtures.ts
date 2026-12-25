// Synthetic flake report for the flake-report tests (names from the demo month).
import type { FlakyReport, FlakyTestReport } from '../../../src/core/flaky/analyze.js';
import type { FlakeInput } from '../../../src/core/report/flake.js';

export function flakeTest(over: Partial<FlakyTestReport> & { testId: string }): FlakyTestReport {
  return {
    file: `tests/${over.testId}.spec.ts`,
    titlePath: [over.testId],
    project: 'chromium',
    tier: 'P1',
    runs: 20,
    flakyRuns: 0,
    flakeRate: 0,
    wilson: 0,
    status: 'stable',
    escalate: false,
    retryFlakes: 0,
    commitFlakes: 0,
    category: null,
    categoryCounts: {},
    fixHint: null,
    p50Ms: 1000,
    p95Ms: 2000,
    slow: false,
    slowTimeout: false,
    ...over,
  };
}

export const flakeReport: FlakyReport = {
  escalated: [
    flakeTest({
      testId: 'pay',
      tier: 'P0',
      runs: 30,
      flakyRuns: 3,
      flakeRate: 0.1,
      wilson: 0.0346,
      status: 'quarantine',
      escalate: true,
      category: 'locator',
      fixHint: 'Prefer getByRole/getByTestId.',
    }),
  ],
  ranked: [
    flakeTest({
      testId: 'create',
      runs: 30,
      flakyRuns: 4,
      flakeRate: 4 / 30,
      wilson: 0.0531,
      status: 'quarantine',
      category: 'timeout',
      fixHint: 'Wait on state, not time.',
      p95Ms: 31_000,
      slow: true,
      slowTimeout: true,
    }),
    flakeTest({
      testId: 'delete',
      runs: 30,
      flakyRuns: 1,
      flakeRate: 1 / 30,
      wilson: 0.0059,
      status: 'investigate',
      category: 'network',
      fixHint: 'Mock or retry the backend call.',
    }),
    flakeTest({ testId: 'search', runs: 40 }),
  ],
  insufficient: [flakeTest({ testId: 'new', runs: 2 })],
  suiteMedianP95Ms: 2000,
  warnings: ['2 reports had no commit'],
};

export const flakeInput = (over: Partial<FlakeInput> = {}): FlakeInput => ({
  projectName: 'demo-shop',
  generatedAt: '2026-12-24T01:00:00.000Z',
  windowDays: 30,
  config: { minRuns: 5, investigateRate: 0.02, quarantineRate: 0.1 },
  report: flakeReport,
  warnings: [{ message: 'admin: churn unknown' }],
  ...over,
});
