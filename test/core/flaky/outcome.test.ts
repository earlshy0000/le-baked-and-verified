import { describe, expect, it } from 'vitest';
import { type AttemptStatus, testOutcome } from '../../../src/core/flaky/outcome.js';

// Mirrors computeTestCaseOutcome in @playwright/test 1.66.1 (docs/decisions.md).
describe('testOutcome', () => {
  it.each<{ label: string; statuses: AttemptStatus[]; expected: AttemptStatus; outcome: string }>([
    { label: 'one pass', statuses: ['passed'], expected: 'passed', outcome: 'passed' },
    {
      label: 'fail, then pass',
      statuses: ['failed', 'passed'],
      expected: 'passed',
      outcome: 'flaky',
    },
    {
      label: 'timeout, then pass',
      statuses: ['timedOut', 'passed'],
      expected: 'passed',
      outcome: 'flaky',
    },
    {
      label: 'all fail',
      statuses: ['failed', 'failed', 'failed'],
      expected: 'passed',
      outcome: 'failed',
    },
    {
      label: 'all time out',
      statuses: ['timedOut', 'timedOut'],
      expected: 'passed',
      outcome: 'failed',
    },
    {
      label: 'test.fail() that fails',
      statuses: ['failed'],
      expected: 'failed',
      outcome: 'passed',
    },
    {
      label: 'test.fail() that passes',
      statuses: ['passed'],
      expected: 'failed',
      outcome: 'failed',
    },
    { label: 'no attempts', statuses: [], expected: 'passed', outcome: 'skipped' },
    { label: 'expected skip', statuses: ['skipped'], expected: 'skipped', outcome: 'skipped' },
    {
      label: 'skipped, not expected',
      statuses: ['skipped'],
      expected: 'passed',
      outcome: 'skipped',
    },
    {
      label: 'only interrupted',
      statuses: ['interrupted'],
      expected: 'passed',
      outcome: 'skipped',
    },
    {
      label: 'fail, interrupted',
      statuses: ['failed', 'interrupted'],
      expected: 'passed',
      outcome: 'failed',
    },
    {
      label: 'pass, interrupted',
      statuses: ['passed', 'interrupted'],
      expected: 'passed',
      outcome: 'passed',
    },
    {
      label: 'fail, did not run',
      statuses: ['failed', 'skipped'],
      expected: 'passed',
      outcome: 'failed',
    },
    {
      label: 'fail, expected skip',
      statuses: ['failed', 'skipped'],
      expected: 'skipped',
      outcome: 'flaky',
    },
    {
      label: 'pass, then fail',
      statuses: ['passed', 'failed'],
      expected: 'passed',
      outcome: 'flaky',
    },
  ])('$label → $outcome', ({ statuses, expected, outcome }) => {
    expect(testOutcome(statuses, expected)).toBe(outcome);
  });
});
