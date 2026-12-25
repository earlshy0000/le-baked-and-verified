import { describe, expect, it } from 'vitest';
import { DIMENSION_LABEL, plainNote, raisedNote } from '../../../src/core/report/labels.js';
import { assessment } from './fixtures.js';

describe('plain client text (Earl, 2026-12-25)', () => {
  it('labels every dimension in words', () => {
    expect(DIMENSION_LABEL.dataIntegrity).toBe('Data integrity');
    expect(DIMENSION_LABEL.coverageGap).toBe('Test coverage gap');
    expect(Object.values(DIMENSION_LABEL).every((l) => !/[a-z][A-Z]/.test(l))).toBe(true);
  });

  it('says why the minimum tier raised a feature, with the rating', () => {
    const a = assessment('admin', 'P1', 4.2, 1, {
      impact: { revenue: 2, usersAffected: 1, dataIntegrity: 5, regulatory: 5, reputation: 1 },
      overrides: [
        {
          rule: 'floorP1IfImpact',
          dimensions: ['dataIntegrity', 'regulatory'],
          from: 'P3',
          to: 'P1',
        },
      ],
    });
    expect(raisedNote(a)).toBe('Raised from P3: Data integrity and Regulatory are rated 5.');
    expect(raisedNote(assessment('x', 'P0', 20))).toBeNull();
  });

  it('turns the known data notes into plain words and leaves others as they are', () => {
    expect(plainNote('churn unknown: no mapping globs')).toBe(
      'code churn unknown: no source files are mapped to this feature, so churn counts as 1 (the lowest).',
    );
    expect(plainNote('churn not ranked: only one feature has mapping globs')).toBe(
      'code churn not ranked: only this feature has source files mapped, so churn counts as 1 (the lowest).',
    );
    expect(plainNote('shallow clone: churn incomplete, use fetch-depth: 0')).toBe(
      'code churn may be too low: the git history is incomplete (a shallow clone).',
    );
    expect(plainNote('something new')).toBe('something new');
  });
});
