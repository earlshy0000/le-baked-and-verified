import { afterAll, describe, expect, it } from 'vitest';
import { renderAuditHtml } from '../../src/adapters/report-html.js';
import { renderAuditMarkdown } from '../../src/adapters/report-markdown.js';
import { type AuditAi, buildAuditModel } from '../../src/core/report/model.js';
import { assessment, input } from '../core/report/fixtures.js';

const originalTz = process.env.TZ;
process.env.TZ = 'Asia/Manila';
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const base = buildAuditModel(
  input([
    assessment('checkout', 'P0', 18.9, 3),
    assessment('admin', 'P1', 12, 1),
    assessment('wishlist', 'P3', 2, 1),
  ]),
);
const ai: AuditAi = {
  summary: ['Checkout is the top risk <b>now</b>.\n## Not a heading'],
  rationale: [
    {
      featureId: 'checkout',
      name: 'Name of checkout',
      tier: 'P0',
      source: 'ai',
      text: 'Revenue rides on it.',
      questions: ['How many orders fail?'],
    },
    {
      featureId: 'admin',
      name: 'Name of admin',
      tier: 'P1',
      source: 'computed',
      text: 'Name of admin is P1: impact 2.00 × likelihood 6.00 = 12.00.',
      questions: [],
    },
  ],
  used: [
    { task: 'report.summary', model: 'qwen3.5:9b-q8_0', version: 'v1' },
    { task: 'risk.rationale', model: 'qwen3.5:9b-q8_0', version: 'v1' },
  ],
};
const BOX = 'AI-assisted note — reviewed by consultant';

describe('audit report with --ai (03 §4.4, decisions A3, A4, A8, G2)', () => {
  const md = renderAuditMarkdown({ ...base, ai });
  const html = renderAuditHtml({ ...base, ai });

  it('without ai, adds nothing', () => {
    for (const out of [renderAuditMarkdown(base), renderAuditHtml(base)]) {
      expect(out).not.toMatch(/AI-assisted|Rationale|Computed \(rule-based/);
    }
  });

  it('keeps the computed summary and adds the AI bullets in the marked box', () => {
    const section1 = md.slice(md.indexOf('## 1.'), md.indexOf('## 2.'));
    for (const b of base.summary) expect(section1).toContain(`- ${b}`);
    // One line per item: model text cannot start a heading.
    expect(section1).toContain(
      `> **${BOX}**\n>\n> - Checkout is the top risk <b>now</b>. ## Not a heading`,
    );
    expect(html).toContain(`<div class="ai-note"><p class="ai-label">${BOX}</p>`);
    expect(html).toContain('Checkout is the top risk &lt;b&gt;now&lt;/b&gt;.');
  });

  it('shows the P0/P1 rationale under the tier table: AI in the box, computed outside it', () => {
    const section3 = md.slice(md.indexOf('## 3.'), md.indexOf('## 4.'));
    expect(section3).toContain('### Rationale for P0 and P1 features');
    expect(section3).toContain(
      `**Name of checkout (\`checkout\`), P0**\n\n> **${BOX}**\n>\n> Revenue rides on it.\n>\n> Ask the client:\n>\n> - How many orders fail?`,
    );
    expect(section3).toContain('**Name of admin (`admin`), P1**\n\nName of admin is P1:');
    expect(section3.slice(section3.indexOf('### Rationale'))).not.toContain('wishlist');
    // The box appears for the summary and checkout only, never for the computed sentence.
    expect(md.match(/AI-assisted note/g)).toHaveLength(2);
    expect(html.match(/class="ai-note"/g)).toHaveLength(2);
    expect(html).toContain('<p>Name of admin is P1:');
    expect(md + html).not.toContain('Computed (rule-based');
  });

  it('names model and prompt version per task in the appendix (04 §7.5)', () => {
    const line = (t: string) => `${t}: AI-assisted (model: qwen3.5:9b-q8_0, prompt v1)`;
    expect(md).toContain(
      `### AI-assisted text\n\n- ${line('report.summary')}\n- ${line('risk.rationale')}\n\n### Data notes`,
    );
    expect(html).toContain(`<li>${line('report.summary')}</li>`);
  });

  it('with --ai but no AI text: no box, computed rationale, and the appendix says so', () => {
    const none: AuditAi = {
      summary: [],
      rationale: ai.rationale.map((r) => ({ ...r, source: 'computed' as const, questions: [] })),
      used: [],
    };
    const out = renderAuditMarkdown({ ...base, ai: none });
    expect(out).not.toContain('AI-assisted note');
    expect(out).toContain('### AI-assisted text\n\nNone: no AI text in this report.');
    expect(renderAuditHtml({ ...base, ai: none })).not.toContain('class="ai-note"');
  });
});
