import { describe, expect, it } from 'vitest';
import {
  churnLevels,
  coverageGap,
  defectLevel,
  likelihood,
} from '../../../src/core/risk/likelihood.js';

const levelsOf = (lines: (number | null)[]): number[] => {
  const input = lines.map((l, i) => ({ id: `f${String(i)}`, lines: l }));
  const { levels } = churnLevels(input);
  return input.map(({ id }) => levels[id] ?? NaN);
};

describe('churnLevels: percent rank, ties take the upper bucket, 0 lines → 1 (03 §1.2)', () => {
  it.each([
    [
      [100, 100, 100, 100, 0],
      [5, 5, 5, 5, 1],
    ],
    [
      [0, 0, 0, 50],
      [1, 1, 1, 5],
    ],
    [
      [0, 10, 10, 50, 100],
      [1, 3, 3, 4, 5],
    ],
    [
      [10, 20, 30, 40, 50, 60],
      [1, 1, 2, 3, 4, 5],
    ], // exact 20/40/60/80 boundaries
    [
      [60, 50, 40, 30, 20, 10],
      [5, 4, 3, 2, 1, 1],
    ], // input order does not matter
    [
      [7, 7, 7],
      [5, 5, 5],
    ], // all tied, non-zero: highest rank
    [
      [0, 0, 0],
      [1, 1, 1],
    ], // all zero
    [[42], [1]], // a single ranked feature: no spread to rank against
    [[], []],
  ])('%j → %j', (lines, expected) => {
    expect(levelsOf(lines)).toEqual(expected);
  });

  it('warns when only one feature is ranked', () => {
    const { levels, warnings } = churnLevels([
      { id: 'solo', lines: 42 },
      { id: 'unmapped', lines: null },
    ]);
    expect(levels).toEqual({ solo: 1, unmapped: 1 });
    expect(warnings).toEqual([
      { featureId: 'solo', message: 'churn not ranked: only one feature has mapping globs' },
      { featureId: 'unmapped', message: 'churn unknown: no mapping globs' },
    ]);
  });

  it('gives churn 1 and a warning to a feature with no mapping globs, outside the ranking', () => {
    const { levels, warnings } = churnLevels([
      { id: 'a', lines: 0 },
      { id: 'unmapped', lines: null },
      { id: 'b', lines: 50 },
    ]);
    expect(levels).toEqual({ a: 1, unmapped: 1, b: 5 });
    expect(warnings).toEqual([
      { featureId: 'unmapped', message: 'churn unknown: no mapping globs' },
    ]);
  });
});

describe('defectLevel (03 §1.2)', () => {
  it.each([
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 4],
    [4, 4],
    [5, 5],
    [6, 5],
  ])('%i defects → %i', (count, level) => {
    expect(defectLevel(count)).toBe(level);
  });
});

describe('coverageGap (decisions.md)', () => {
  const no = false;
  const yes = true;
  it.each([
    { label: 'no tests at all', featureTestsMatch: no, pathTestsMatch: [null, null], expected: 5 },
    {
      label: 'declared path tests match nothing',
      featureTestsMatch: no,
      pathTestsMatch: [no, no],
      expected: 5,
    },
    {
      label: 'no paths and no feature tests',
      featureTestsMatch: no,
      pathTestsMatch: [],
      expected: 5,
    },
    {
      label: 'feature-level tests cover every path',
      featureTestsMatch: yes,
      pathTestsMatch: [null, null],
      expected: 1,
    },
    {
      label: 'feature tests, one path without its own',
      featureTestsMatch: yes,
      pathTestsMatch: [yes, no],
      expected: 1,
    },
    {
      label: 'every path has a matching test',
      featureTestsMatch: no,
      pathTestsMatch: [yes, yes],
      expected: 1,
    },
    {
      label: 'some path has no test',
      featureTestsMatch: no,
      pathTestsMatch: [yes, null],
      expected: 3,
    },
    {
      label: 'some path tests match nothing',
      featureTestsMatch: no,
      pathTestsMatch: [yes, no],
      expected: 3,
    },
  ])('$label → $expected', ({ featureTestsMatch, pathTestsMatch, expected }) => {
    expect(coverageGap({ featureTestsMatch, pathTestsMatch })).toBe(expected);
  });
});

describe('likelihood (03 §1.2)', () => {
  const weights = { churn: 0.35, defectHistory: 0.3, complexity: 0.2, coverageGap: 0.15 };

  it('checkout worked example → 3.85', () => {
    expect(
      likelihood(weights, { churn: 4, defectHistory: 4, complexity: 4, coverageGap: 3 }),
    ).toBeCloseTo(3.85, 10);
  });

  it('all 1 → 1 and all 5 → 5', () => {
    expect(
      likelihood(weights, { churn: 1, defectHistory: 1, complexity: 1, coverageGap: 1 }),
    ).toBeCloseTo(1, 10);
    expect(
      likelihood(weights, { churn: 5, defectHistory: 5, complexity: 5, coverageGap: 5 }),
    ).toBeCloseTo(5, 10);
  });
});
