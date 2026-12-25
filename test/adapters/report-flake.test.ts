import { afterAll, describe, expect, it } from 'vitest';
import { renderFlakeHtml } from '../../src/adapters/report-html.js';
import { renderFlakeMarkdown } from '../../src/adapters/report-markdown.js';
import { buildFlakeModel } from '../../src/core/report/flake.js';
import { flakeInput, flakeReport, flakeTest } from '../core/report/flake-fixtures.js';

const originalTz = process.env.TZ;
process.env.TZ = 'Asia/Manila';
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const model = buildFlakeModel(flakeInput());
const md = renderFlakeMarkdown(model);
const doc = renderFlakeHtml(model);
const SECTIONS = [
  '1. Summary',
  '2. Escalations',
  '3. Ranking',
  '4. Categories',
  '5. Slow tests',
  '6. Insufficient data',
  '7. Method',
];

describe('renderFlakeMarkdown', () => {
  it('has the title, the local time and sections 1–7', () => {
    expect(md.startsWith('# Flake report: demo-shop\n')).toBe(true);
    expect(md).toContain(
      'Generated 2026-12-24 09:00 (UTC+08:00) by bake-verify. Window: last 30 days.',
    );
    expect(md.split('\n').filter((l) => l.startsWith('## '))).toEqual(
      SECTIONS.map((s) => `## ${s}`),
    );
  });

  it('lists the escalation and the ranking with their actions', () => {
    expect(md).toContain(
      '| quarantine | P0 | 3/30 | 10.0% | 0.035 | locator | 2.0s | tests/pay.spec.ts › pay [chromium] |',
    );
    expect(md).toContain(
      '| 1 | quarantine | P1 | 4/30 | 13.3% | 0.053 | timeout | 31.0s slow | tests/create.spec.ts › create [chromium] |',
    );
    expect(md).toContain('- **tests/create.spec.ts › create [chromium]**: Quarantine (test.fixme');
  });

  it('says so when a section is empty', () => {
    const quiet = renderFlakeMarkdown(
      buildFlakeModel(
        flakeInput({
          report: {
            ...flakeReport,
            escalated: [],
            ranked: [flakeTest({ testId: 'ok' })],
            insufficient: [],
          },
        }),
      ),
    );
    expect(quiet).toContain('## 2. Escalations\n\nNone: no P0 test is at investigate or above.');
    expect(quiet).toContain('## 3. Ranking\n\nNo test is at investigate or quarantine.');
    expect(quiet).toContain('## 6. Insufficient data\n\nNone.');
  });
});

describe('renderFlakeHtml', () => {
  it('has the same sections, tier badges and escaped text', () => {
    const headings = [...doc.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(headings).toEqual(SECTIONS);
    expect(doc).toContain('<span class="tier tier-p0">P0</span>');
    expect(doc).toContain('tests/pay.spec.ts › pay [chromium]');
    const evil = renderFlakeHtml(
      buildFlakeModel(
        flakeInput({
          report: { ...flakeReport, insufficient: [flakeTest({ testId: '<img src=x>' })] },
        }),
      ),
    );
    expect(evil).toContain('&lt;img src=x&gt;');
    expect(evil).not.toContain('<img');
  });

  it('shows the same numbers as the Markdown', () => {
    for (const r of [...model.escalations, ...model.ranking]) {
      expect(doc).toContain(`<td class="num">${r.rate}</td>`);
      expect(md).toContain(`| ${r.rate} |`);
    }
    expect(doc).toContain('Suite flake rate 6.2%');
  });
});
