import { afterAll, describe, expect, it } from 'vitest';
import { renderAuditHtml } from '../../src/adapters/report-html.js';
import { renderAuditMarkdown } from '../../src/adapters/report-markdown.js';
import { fixed } from '../../src/core/report/format.js';
import { buildAuditModel } from '../../src/core/report/model.js';
import { buildFlakeModel } from '../../src/core/report/flake.js';
import { assessment, input } from '../core/report/fixtures.js';
import { flakeInput } from '../core/report/flake-fixtures.js';

// Pinned like report-markdown.test.ts, so the header is deterministic.
const originalTz = process.env.TZ;
process.env.TZ = 'Asia/Manila';
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const model = buildAuditModel(
  input(
    [
      assessment('checkout', 'P0', 18.9, 3),
      assessment('admin', 'P1', 4.2, 1, {
        overrides: [
          { rule: 'floorP1IfImpact', dimensions: ['dataIntegrity'], from: 'P3', to: 'P1' },
        ],
      }),
      assessment('almost-ten', 'P2', 9.96, 1),
    ],
    {
      featureNames: {
        checkout: 'Checkout <script>x</script>',
        admin: 'Admin',
        'almost-ten': 'Almost ten',
      },
      warnings: [{ featureId: 'admin', message: 'churn unknown: no mapping globs' }],
    },
  ),
);
const doc = renderAuditHtml(model);
const text = (h: string) =>
  h
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('renderAuditHtml (03 §4.1)', () => {
  it('has the title, the local generated time and sections 1–6 in order (no results)', () => {
    expect(doc).toContain('<h1>Risk audit: demo-shop</h1>');
    expect(doc).toContain('(UTC+08:00)');
    const headings = [...doc.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(headings).toEqual([
      '1. Executive summary',
      '2. Risk matrix',
      '3. Tier table',
      '4. Coverage gaps',
      '5. Recommended plan',
      '6. Method appendix',
    ]);
  });

  it('escapes model text (a feature name with a script tag stays text)', () => {
    expect(doc).not.toContain('<script>');
    expect(doc).toContain('Checkout &lt;script&gt;x&lt;/script&gt;');
  });

  it('shows the same numbers as the Markdown report', () => {
    const md = renderAuditMarkdown(model);
    for (const r of model.tierTable) {
      expect(md).toContain(fixed(r.score, 1));
      expect(doc).toContain(`<td class="num">${fixed(r.score, 1)}</td>`);
    }
    for (const bullet of model.summary) expect(text(doc)).toContain(text(bullet));
    expect(doc).toContain('<td class="num">0.30</td>'); // an impact weight, as in the Markdown
  });

  it('writes each tier as text next to its colour (R5)', () => {
    expect(doc).toContain('<span class="tier tier-p0">P0</span>');
    expect(doc).toContain('<span class="tier tier-p1">P1</span>');
    expect(doc).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u); // no emoji
  });

  it('shows Markdown backticks in model text as code, never as markup', () => {
    expect(doc).toContain('PRs that touch the feature (via <code>select</code>) + nightly');
    expect(doc).not.toContain('`');
  });

  it('draws the risk matrix as inline SVG with a legend, and has no placeholder', () => {
    expect(doc).toMatch(/<h2>2\. Risk matrix<\/h2>\n<svg class="matrix" /);
    expect(doc.match(/<circle /g)).toHaveLength(3);
    expect(doc).toContain(
      '<td>Checkout &lt;script&gt;x&lt;/script&gt; (<code>checkout</code>)</td><td><span class="tier tier-p0">P0</span></td>',
    );
    expect(doc).not.toContain('Not yet in the audit');
    expect(doc).not.toContain('class="placeholder"');
  });

  it('lists the coverage gap and the P0 plan', () => {
    expect(text(doc)).toContain('Test coverage gap 3');
    expect(text(doc)).not.toMatch(/\b[a-z]+[A-Z][a-z]+\b|safety floor|mapping globs/);
    expect(doc).toMatch(/<ol class="plan">\s*<li>/);
  });
});

describe('renderAuditHtml section 5 with ingested results', () => {
  it('shows the pass rate, the flake top 10 and slow tests, and renumbers the rest', () => {
    const page = renderAuditHtml(
      buildAuditModel(
        input([assessment('checkout', 'P0', 18.9, 3)], {
          suite: {
            windowDays: 30,
            runs: 60,
            passRate: 0.988,
            flake: buildFlakeModel(flakeInput()),
          },
        }),
      ),
    );
    const headings = [...page.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(headings.slice(4)).toEqual([
      '5. Existing suite health',
      '6. Recommended plan',
      '7. Method appendix',
    ]);
    expect(page).toContain('<li>Pass rate 98.8% over 60 runs in the last 30 days.</li>');
    expect(page).toContain('<td>quarantine</td><td><span class="tier tier-p0">P0</span></td>');
  });
});
