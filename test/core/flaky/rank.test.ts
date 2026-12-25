import { describe, expect, it } from 'vitest';
import { compareRanked, flakeStatus, wilsonLower } from '../../../src/core/flaky/rank.js';
import { CFG } from './build.js';

describe('wilsonLower (03 §2.3)', () => {
  it.each([
    { k: 0, n: 10, expected: 0 },
    { k: 1, n: 2, expected: 0.094529 },
    { k: 5, n: 100, expected: 0.021543 },
    { k: 50, n: 100, expected: 0.40383 },
    { k: 0, n: 0, expected: 0 },
  ])('($k, $n) → $expected', ({ k, n, expected }) => {
    expect(wilsonLower(k, n)).toBeCloseTo(expected, 6);
  });

  it('clamps the float noise of (0, n) to exactly 0', () => {
    expect(Object.is(wilsonLower(0, 10), 0)).toBe(true);
    expect(wilsonLower(0, 10)).toBeGreaterThanOrEqual(0);
  });
});

describe('flakeStatus (03 §2.4)', () => {
  it.each([
    { label: '4 runs (< minRuns)', k: 1, n: 4, expected: 'insufficient-data' },
    { label: '5 runs, none flaky', k: 0, n: 5, expected: 'stable' },
    { label: 'just under 2%', k: 1, n: 51, expected: 'stable' },
    { label: 'exactly 2%', k: 1, n: 50, expected: 'investigate' },
    { label: 'exactly 2% (3/150)', k: 3, n: 150, expected: 'investigate' },
    { label: 'just under 10%', k: 9, n: 91, expected: 'investigate' },
    { label: 'exactly 10%', k: 10, n: 100, expected: 'quarantine' },
    { label: 'exactly 10% (3/30)', k: 3, n: 30, expected: 'quarantine' },
  ])('$label → $expected', ({ k, n, expected }) => {
    expect(flakeStatus(k, n, CFG)).toBe(expected);
  });
});

describe('compareRanked', () => {
  const row = (testId: string, flakyRuns: number, runs: number) => ({
    testId,
    flakyRuns,
    runs,
    flakeRate: flakyRuns / runs,
    wilson: wilsonLower(flakyRuns, runs),
  });

  it('orders by Wilson, then rate, then flaky runs, then test id', () => {
    const rows = [
      row('b', 1, 10),
      row('a', 1, 10),
      row('c', 5, 100),
      row('d', 2, 5),
      row('e', 10, 50),
    ];
    expect(rows.sort(compareRanked).map((r) => r.testId)).toEqual(['d', 'e', 'c', 'a', 'b']);
  });

  it('ranks a larger sample above a higher raw rate from a tiny one', () => {
    // 1/2 = 50% has a lower Wilson bound (0.0945) than 20/100 = 20% (0.1334).
    expect(
      [row('small', 1, 2), row('big', 20, 100)].sort(compareRanked).map((r) => r.testId),
    ).toEqual(['big', 'small']);
  });
});
