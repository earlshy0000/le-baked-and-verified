import { describe, expect, it } from 'vitest';
import { html, page, raw } from '../../src/adapters/render.js';

describe('html (decisions.md "HTML reports")', () => {
  it('escapes every interpolated value', () => {
    expect(html`<td>${'<script>alert("x")</script> & \'y\''}</td>`.value).toBe(
      '<td>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;</td>',
    );
  });

  it('keeps nested html, joins arrays, prints numbers, skips null and undefined', () => {
    const rows = ['a<', 'b'].map((x) => html`<li>${x}</li>`);
    expect(html`<ul>${rows}</ul>${3}${null}${undefined}`.value).toBe(
      '<ul><li>a&lt;</li><li>b</li></ul>3',
    );
  });

  it('raw() is the only way in without escaping', () => {
    expect(html`${raw('<b>ok</b>')}`.value).toBe('<b>ok</b>');
  });
});

describe('page', () => {
  const doc = page('Risk audit: <demo>', html`<p>hi</p>`);

  it('is one self-contained HTML document with an escaped title', () => {
    expect(doc.startsWith('<!DOCTYPE html>\n<html lang="en">')).toBe(true);
    expect(doc).toContain('<title>Risk audit: &lt;demo&gt;</title>');
    expect(doc).toContain('<meta charset="utf-8">');
    expect(doc).toContain('@page');
  });

  it('loads nothing from outside (no http(s), no external stylesheet or script)', () => {
    expect(doc).not.toMatch(/(src|href)\s*=\s*["']?(https?:)?\/\//i);
    expect(doc).not.toMatch(/@import|<script|<link/i);
  });
});
