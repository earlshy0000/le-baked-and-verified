import { describe, expect, it } from 'vitest';
import { matrixSvg, PLOT } from '../../src/adapters/matrix-svg.js';
import type { AuditModel } from '../../src/core/report/model.js';

type Point = AuditModel['matrix'][number];
const point = (n: number, over: Partial<Point> = {}): Point => ({
  n,
  featureId: `f${String(n)}`,
  name: `Feature ${String(n)}`,
  tier: 'P1',
  impact: 3,
  likelihood: 3,
  cell: { impact: 3, likelihood: 3 },
  ...over,
});
const circles = (svg: string) =>
  [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map((m) => [
    Number(m[1]),
    Number(m[2]),
  ]);

describe('matrixSvg', () => {
  it('is an accessible image with a 5 × 5 grid and axis labels', () => {
    const svg = matrixSvg([point(1)]).value;
    expect(svg).toMatch(
      /^<svg [^>]*role="img" aria-label="Risk matrix: 1 feature by impact and likelihood"/,
    );
    expect(svg.match(/<rect class="cell"/g)).toHaveLength(25);
    expect(svg).toContain('>Likelihood</text>');
    expect(svg).toContain('>Impact</text>');
  });

  it('plots likelihood on x and impact on y, 5 at the top, coloured by tier', () => {
    const svg = matrixSvg([
      point(1, { likelihood: 1, impact: 1, tier: 'P3' }),
      point(2, { likelihood: 5, impact: 5, tier: 'P0' }),
    ]).value;
    const [low, high] = circles(svg);
    // Cells are centred on the whole numbers: 1 is the middle of the first cell.
    const c = PLOT.size / 10;
    expect(low).toEqual([PLOT.x + c, PLOT.y + PLOT.size - c]);
    expect(high).toEqual([PLOT.x + PLOT.size - c, PLOT.y + c]);
    expect(svg).toContain('class="dot tier-p0"');
    expect(svg).toContain('<title>2. Feature 2: P0, impact 5.0, likelihood 5.0</title>');
  });

  it('spreads points at the same spot on a ring so none hides another', () => {
    const at = circles(matrixSvg([point(1), point(2), point(3)]).value);
    expect(new Set(at.map(([x, y]) => `${String(x)},${String(y)}`)).size).toBe(3);
    const centre = PLOT.x + PLOT.size / 2;
    for (const [x] of at) expect(Math.abs((x ?? 0) - centre)).toBeLessThan(PLOT.size / 10);
  });

  it('escapes names', () => {
    const svg = matrixSvg([point(1, { name: '<script>x</script>' })]).value;
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).not.toContain('<script>');
  });
});
