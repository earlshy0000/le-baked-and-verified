/** Raw per-attempt status, as Playwright writes it and test_result stores it (02 §6). */
export const ATTEMPT_STATUSES = ['passed', 'failed', 'timedOut', 'skipped', 'interrupted'] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

/** Per-test outcome of one run. flaky = 03 §2.2 retry flake. */
export type Outcome = 'passed' | 'failed' | 'flaky' | 'skipped';

/**
 * Mirrors computeTestCaseOutcome in @playwright/test 1.66.1 exactly: interrupted attempts are
 * ignored, a skipped attempt counts only when the test expects to be skipped, and flaky means
 * at least one unexpected attempt plus at least one expected one (or expected skip).
 */
export function testOutcome(
  statuses: readonly AttemptStatus[],
  expectedStatus: AttemptStatus,
): Outcome {
  let skipped = 0;
  let expected = 0;
  let unexpected = 0;
  for (const status of statuses) {
    if (status === 'interrupted') continue;
    if (status === 'skipped') {
      if (expectedStatus === 'skipped') skipped++;
    } else if (status === expectedStatus) expected++;
    else unexpected++;
  }
  if (expected === 0 && unexpected === 0) return 'skipped';
  if (unexpected === 0) return 'passed';
  if (expected === 0 && skipped === 0) return 'failed';
  return 'flaky';
}
