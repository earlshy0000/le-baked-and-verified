// Two synthetic months for the monthly-report tests.
import type { AttemptStatus } from '../../../src/core/flaky/outcome.js';
import type {
  AttemptInput,
  FlakyInput,
  RunInput,
  TestInput,
} from '../../../src/core/flaky/types.js';
import type { Tier } from '../../../src/core/risk/types.js';
import type { MonthlyInput } from '../../../src/core/report/monthly.js';

// Two synthetic months. Each run: test id -> attempt statuses (last = final attempt).
export type Plan = Record<string, AttemptStatus[]>;
const TESTS: [string, Tier | undefined][] = [
  ['pay', 'P0'],
  ['login', 'P0'],
  ['create', 'P1'],
  ['delete', 'P1'],
  ['search', 'P2'],
  ['legacy', undefined],
  ['skipme', undefined],
];
export const ok: AttemptStatus[] = ['passed'];
export const flaky: AttemptStatus[] = ['failed', 'passed'];
export const red: AttemptStatus[] = ['failed', 'failed'];
export const base = (over: Plan = {}): Plan => ({
  pay: ok,
  login: ok,
  create: ok,
  delete: ok,
  legacy: ['failed'], // test.fail(): failing is passing
  ...over,
});
export const RUNS: [string, string, Plan, string | null][] = [
  ['L1', '2026-10-05T10:00:00.000Z', base({ create: flaky, search: ok }), 'main'],
  ['L2', '2026-10-10T10:00:00.000Z', base({ delete: flaky, search: ok }), 'main'],
  ['L3', '2026-10-15T10:00:00.000Z', base({ search: flaky }), 'main'],
  ['L4', '2026-10-20T10:00:00.000Z', base({ search: ok }), 'main'],
  ['N1', '2026-11-05T10:00:00.000Z', base({ search: ok, skipme: ['skipped'] }), 'main'],
  ['N2', '2026-11-10T10:00:00.000Z', base({ pay: flaky, login: red }), 'main'],
  ['S1', '2026-11-12T10:00:00.000Z', { skipme: ['skipped'] }, 'feature/x'],
  ['N3', '2026-11-15T10:00:00.000Z', base({ create: flaky }), 'main'],
  ['N4', '2026-11-20T10:00:00.000Z', base({ login: red }), 'main'],
  ['D1', '2026-12-02T10:00:00.000Z', base(), 'main'],
];

export function data(runs = RUNS): FlakyInput {
  const tests: TestInput[] = TESTS.map(([id, tier]) => ({
    id,
    file: `tests/${id}.spec.ts`,
    titlePath: [id],
    project: 'chromium',
    ...(tier && { tier }),
  }));
  const runInputs: RunInput[] = runs.map(([id, startedAt, , branch]) => ({
    id,
    commitSha: `sha-${id}`,
    startedAt,
    branch,
  }));
  const attempts: AttemptInput[] = runs.flatMap(([runId, , plan]) =>
    Object.entries(plan).flatMap(([testId, statuses]) =>
      statuses.map((status, attempt) => ({
        runId,
        testId,
        attempt,
        status,
        expectedStatus: testId === 'legacy' ? 'failed' : 'passed',
        durationMs: 100,
        errorMessage: null,
      })),
    ),
  );
  return { runs: runInputs, tests, attempts };
}

export const input = (over: Partial<MonthlyInput> = {}): MonthlyInput => ({
  projectName: 'demo-shop',
  generatedAt: '2026-12-03T01:00:00.000Z',
  month: '2026-11',
  previous: '2026-10',
  toDate: false,
  prevStart: '2026-10-01T00:00:00.000Z',
  start: '2026-11-01T00:00:00.000Z',
  end: '2026-12-01T00:00:00.000Z',
  config: { minRuns: 3, investigateRate: 0.02, quarantineRate: 0.1 },
  data: data(),
  addedSpecs: [
    { file: 'tests/x.spec.ts', tier: null },
    { file: 'tests/pay.spec.ts', tier: 'P0' },
  ],
  gaps: [{ name: 'Refunds', tier: 'P1', meaning: 'no tests match the feature' }],
  warnings: [],
  ...over,
});
export const label = (id: string) => `tests/${id}.spec.ts › ${id} [chromium]`;
