// Renders the demo audit to PDF with a real browser (decisions.md "PDF browser").
// Opt-in: PDF_IT=1 pnpm test:it. Needs Playwright's Chromium or an installed Google Chrome.
import { describe, expect, it } from 'vitest';
import { htmlToPdf } from '../../src/adapters/pdf.js';
import { renderAuditHtml } from '../../src/adapters/report-html.js';
import { buildAuditModel } from '../../src/core/report/model.js';
import { assessment, input } from '../core/report/fixtures.js';

describe.runIf(process.env.PDF_IT === '1')('htmlToPdf (real browser)', () => {
  it('writes an A4 PDF with the audit', async () => {
    const model = buildAuditModel(input([assessment('checkout', 'P0', 18.9, 3)]));
    const started = performance.now();
    const { pdf, browser } = await htmlToPdf(renderAuditHtml(model));
    const ms = Math.round(performance.now() - started);
    const head = Buffer.from(pdf.subarray(0, 5)).toString('latin1');
    const pages = (
      Buffer.from(pdf)
        .toString('latin1')
        .match(/\/Type\s*\/Page[^s]/g) ?? []
    ).length;
    console.log(
      `pdf: ${String(pdf.length)} bytes, ${String(pages)} pages, ${browser}, ${String(ms)} ms`,
    );
    expect(head).toBe('%PDF-');
    expect(pages).toBeGreaterThan(0);
  });
});
