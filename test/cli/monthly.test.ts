import { afterAll, describe, expect, it } from 'vitest';
import { monthBounds } from '../../src/cli/monthly.js';
import { BakeVerifyError } from '../../src/errors.js';

const originalTz = process.env.TZ;
process.env.TZ = 'Asia/Manila';
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe('monthBounds (decisions.md "Monthly report", M1)', () => {
  const now = new Date('2026-12-24T01:00:00Z'); // 09:00 on 24 Dec in Manila

  it('defaults to the last complete month, at local midnight', () => {
    expect(monthBounds(undefined, now)).toEqual({
      month: '2026-11',
      previous: '2026-10',
      toDate: false,
      prevStart: '2026-09-30T16:00:00.000Z',
      start: '2026-10-31T16:00:00.000Z',
      end: '2026-11-30T16:00:00.000Z',
    });
  });

  it('crosses the year and marks a running month as to date', () => {
    expect(monthBounds('2026-01', now)).toMatchObject({ previous: '2025-12', toDate: false });
    expect(monthBounds('2026-12', now)).toMatchObject({ month: '2026-12', toDate: true });
    expect(monthBounds(undefined, new Date('2026-01-10T00:00:00Z'))).toMatchObject({
      month: '2025-12',
      previous: '2025-11',
    });
  });

  it('rejects a bad or future month', () => {
    expect(() => monthBounds('2026-13', now)).toThrow(BakeVerifyError);
    expect(() => monthBounds('26-11', now)).toThrow('--month must be YYYY-MM');
    expect(() => monthBounds('2027-01', now)).toThrow('2027-01 has not started yet');
  });
});
