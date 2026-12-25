import { afterAll, describe, expect, it } from 'vitest';
import { renderMonthlyHtml } from '../../src/adapters/report-html.js';
import { renderMonthlyMarkdown } from '../../src/adapters/report-markdown.js';
import { buildMonthlyModel } from '../../src/core/report/monthly.js';
import { input } from '../core/report/monthly-fixtures.js';

const originalTz = process.env.TZ;
process.env.TZ = 'Asia/Manila';
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const model = buildMonthlyModel(input());
const md = renderMonthlyMarkdown(model);
const doc = renderMonthlyHtml(model);
const SECTIONS = [
  '1. Summary',
  '2. New, fixed and still-flaky tests',
  '3. Escalations',
  '4. Coverage added this month',
  "5. Next month's focus",
  '6. Method',
];

describe('renderMonthlyMarkdown', () => {
  it('has the title, the month and sections 1–6 (03 §4.2)', () => {
    expect(md.startsWith('# Monthly report: demo-shop, 2026-11\n')).toBe(true);
    expect(md).toContain(
      'Generated 2026-12-03 09:00 (UTC+08:00) by bake-verify. Compared with 2026-10.',
    );
    expect(md.split('\n').filter((l) => l.startsWith('## '))).toEqual(
      SECTIONS.map((s) => `## ${s}`),
    );
  });

  it('shows the comparison, the open red run in local time and the changes', () => {
    expect(md).toContain('| Pass rate | 90.0% | 100.0% | -10.0 points |');
    expect(md).toContain('main is red since 2026-11-20 18:00 (UTC+08:00).');
    expect(md).toContain('| fixed | P1 | 1/4 | 0/4 | tests/delete.spec.ts › delete [chromium] |');
    expect(md).toContain('- P0: tests/pay.spec.ts');
    expect(md).toContain('- No feature: tests/x.spec.ts');
  });

  it('marks a month still running and an unavailable git history', () => {
    const m = renderMonthlyMarkdown(buildMonthlyModel(input({ toDate: true, addedSpecs: null })));
    expect(m.startsWith('# Monthly report: demo-shop, 2026-11 (to date)\n')).toBe(true);
    expect(m).toContain('## 4. Coverage added this month\n\nn/a: git history is not available.');
  });
});

describe('renderMonthlyHtml', () => {
  it('has the same sections and numbers, escaped', () => {
    expect([...doc.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(SECTIONS);
    expect(doc).toContain('<td class="num">-10.0 points</td>');
    expect(doc).toContain('<span class="tier tier-p1">P1</span>');
    const evil = renderMonthlyHtml(
      buildMonthlyModel(input({ gaps: [{ name: '<b>x</b>', tier: 'P0', meaning: 'm' }] })),
    );
    expect(evil).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(evil).not.toContain('<b>x');
  });
});
