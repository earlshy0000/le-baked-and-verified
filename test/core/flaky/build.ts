import type { AttemptStatus } from '../../../src/core/flaky/outcome.js';
import type { FlakyInput, TestInput } from '../../../src/core/flaky/types.js';

export const NOW = new Date('2026-12-21T12:00:00Z');
export const CFG = { windowDays: 30, minRuns: 5, investigateRate: 0.02, quarantineRate: 0.1 };
const DAY = 24 * 60 * 60 * 1000;

/** Small builder for in-memory flaky input; runs default to one day ago. */
export function makeInput() {
  const input: FlakyInput = { runs: [], tests: [], attempts: [] };
  const expected = new Map<string, AttemptStatus>();
  return {
    input,
    run(id: string, commitSha = id, daysAgo: number | null = 1) {
      const startedAt =
        daysAgo === null ? null : new Date(NOW.getTime() - daysAgo * DAY).toISOString();
      input.runs.push({ id, commitSha, startedAt });
    },
    /** expectedStatus is per attempt (decisions.md); here it is set once per test for brevity. */
    test(id: string, extra: Partial<TestInput> & { expectedStatus?: AttemptStatus } = {}) {
      const { expectedStatus = 'passed', ...rest } = extra;
      expected.set(id, expectedStatus);
      input.tests.push({
        id,
        file: `tests/${id}.spec.ts`,
        titlePath: [id],
        project: 'desktop',
        ...rest,
      });
    },
    attempts(
      runId: string,
      testId: string,
      statuses: AttemptStatus[],
      opts: { durationMs?: number | null; errorMessage?: string | null } = {},
    ) {
      statuses.forEach((status, attempt) => {
        const failed = status === 'failed' || status === 'timedOut';
        input.attempts.push({
          runId,
          testId,
          attempt,
          status,
          expectedStatus: expected.get(testId) ?? 'passed',
          durationMs: opts.durationMs === undefined ? 1000 : opts.durationMs,
          errorMessage: failed ? (opts.errorMessage ?? 'Error: boom') : null,
        });
      });
    },
  };
}
