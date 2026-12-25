import { describe, expect, it } from 'vitest';
import { isSlow, median, percentile } from '../../../src/core/flaky/durations.js';

describe('percentile (nearest rank)', () => {
  const ten = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
  it.each([
    { label: 'p50 of 1..10', values: ten, p: 0.5, expected: 5 },
    { label: 'p95 of 1..10', values: ten, p: 0.95, expected: 10 },
    { label: 'p50 of 1..4', values: [4, 1, 3, 2], p: 0.5, expected: 2 },
    { label: 'p95 of one value', values: [100], p: 0.95, expected: 100 },
    {
      label: 'p95 of 1..20',
      values: Array.from({ length: 20 }, (_, i) => i + 1),
      p: 0.95,
      expected: 19,
    },
  ])('$label → $expected', ({ values, p, expected }) => {
    expect(percentile(values, p)).toBe(expected);
  });

  it('gives null for no values', () => {
    expect(percentile([], 0.5)).toBeNull();
  });
});

describe('median', () => {
  it('takes the middle value, or the mean of the two middle values', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('isSlow (03 §2.6)', () => {
  it('flags p95 strictly above 3× the suite median p95', () => {
    expect(isSlow(3000, 1000)).toBe(false);
    expect(isSlow(3001, 1000)).toBe(true);
    expect(isSlow(5000, null)).toBe(false);
  });
});
