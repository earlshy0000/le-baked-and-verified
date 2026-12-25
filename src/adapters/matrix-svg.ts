// Risk matrix as inline SVG (03 §4.1 §2; decisions.md "Risk matrix").
import type { AuditModel } from '../core/report/model.js';
import { fixed } from '../core/report/format.js';
import { html, type SafeHtml } from './render.js';

type Point = AuditModel['matrix'][number];

/** The plot area inside the viewBox; values 0.5–5.5 span it, so each cell is centred on 1–5. */
export const PLOT = { x: 56, y: 16, size: 300 } as const;
const CELL = PLOT.size / 5;
const DOT = 8;
const round = (v: number) => String(Math.round(v * 10) / 10);
// Clamped to 1–5 so a stray value stays on the chart.
const clamp = (v: number) => Math.min(5, Math.max(1, v));
const xOf = (likelihood: number) => PLOT.x + (clamp(likelihood) - 0.5) * CELL;
const yOf = (impact: number) => PLOT.y + PLOT.size - (clamp(impact) - 0.5) * CELL;

/** Points at the same spot sit on a small ring around it, so none hides another. */
function positions(points: Point[]): Map<number, [number, number]> {
  const groups = new Map<string, Point[]>();
  for (const p of points) {
    const key = `${fixed(p.impact, 2)},${fixed(p.likelihood, 2)}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const out = new Map<number, [number, number]>();
  for (const group of groups.values()) {
    const r = group.length === 1 ? 0 : DOT + group.length;
    group.forEach((p, i) => {
      const angle = (2 * Math.PI * i) / group.length - Math.PI / 2;
      out.set(p.n, [xOf(p.likelihood) + r * Math.cos(angle), yOf(p.impact) + r * Math.sin(angle)]);
    });
  }
  return out;
}

export function matrixSvg(points: Point[]): SafeHtml {
  const width = PLOT.x + PLOT.size + 8;
  const height = PLOT.y + PLOT.size + 44;
  const at = positions(points);
  const steps = [1, 2, 3, 4, 5];
  const cells = steps.flatMap((i) =>
    steps.map(
      (l) =>
        html`<rect class="cell" x="${round(PLOT.x + (l - 1) * CELL)}" y="${round(PLOT.y + (5 - i) * CELL)}" width="${round(CELL)}" height="${round(CELL)}"/>`,
    ),
  );
  const ticks = steps.map(
    (v) =>
      html`<text class="tick" x="${round(xOf(v))}" y="${round(PLOT.y + PLOT.size + 14)}" text-anchor="middle">${String(v)}</text><text class="tick" x="${round(PLOT.x - 8)}" y="${round(yOf(v))}" text-anchor="end" dominant-baseline="central">${String(v)}</text>`,
  );
  const dots = points.map((p) => {
    const [x, y] = at.get(p.n) ?? [0, 0];
    return html`<g><title>${String(p.n)}. ${p.name}: ${p.tier}, impact ${fixed(p.impact, 1)}, likelihood ${fixed(p.likelihood, 1)}</title><circle cx="${round(x)}" cy="${round(y)}" r="${String(DOT)}" class="dot tier-${p.tier.toLowerCase()}"/><text class="dot-n" x="${round(x)}" y="${round(y)}" text-anchor="middle" dominant-baseline="central">${String(p.n)}</text></g>`;
  });
  const n = points.length;
  return html`<svg class="matrix" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${String(width)} ${String(height)}" role="img" aria-label="Risk matrix: ${String(n)} feature${n === 1 ? '' : 's'} by impact and likelihood">
${cells}
${ticks}
<text class="axis" x="${round(PLOT.x + PLOT.size / 2)}" y="${String(height - 6)}" text-anchor="middle">Likelihood</text>
<text class="axis" transform="translate(14 ${round(PLOT.y + PLOT.size / 2)}) rotate(-90)" text-anchor="middle">Impact</text>
${dots}
</svg>`;
}
