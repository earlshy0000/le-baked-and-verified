import { describe, expect, it } from 'vitest';
import { fixed, overrideNote } from '../../../src/core/report/format.js';

describe('fixed (display rounding)', () => {
  it.each([
    [2.25 * 1.8, 1, '4.1'], // 4.0499999… in floats, 4.05 in real arithmetic
    [17.325, 1, '17.3'],
    [1.9 * 1.6, 1, '3.0'], // 03 §1.5 profile-edit: 3.04 displays as 3.0
    [9.96, 1, '10.0'],
    [3.85, 2, '3.85'],
    [4.5, 2, '4.50'],
    [0.125, 2, '0.13'],
  ])('fixed(%d, %i) → %s', (value, digits, text) => {
    expect(fixed(value, digits)).toBe(text);
  });
});

describe('overrideNote', () => {
  it('is null without overrides', () => {
    expect(overrideNote([])).toBeNull();
  });

  it('lists each override as from -> to (dimensions)', () => {
    expect(
      overrideNote([
        { rule: 'floorP1IfImpact', dimensions: ['revenue', 'regulatory'], from: 'P3', to: 'P1' },
      ]),
    ).toBe('P3 -> P1 (revenue, regulatory)');
  });
});
