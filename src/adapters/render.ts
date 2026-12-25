// HTML for reports (decisions.md "HTML reports"): a tagged template that escapes every value, and
// one self-contained page (inline CSS, nothing loaded from outside).

/** Already-rendered HTML; only html`` and raw() make it. */
export class SafeHtml {
  constructor(readonly value: string) {}
}

type Value = string | number | SafeHtml | readonly SafeHtml[] | null | undefined;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

const show = (v: Value): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' || typeof v === 'number') return escape(String(v));
  if (v instanceof SafeHtml) return v.value;
  return v.map((x) => x.value).join('');
};

export function html(strings: TemplateStringsArray, ...values: Value[]): SafeHtml {
  return new SafeHtml(
    strings.reduce((out, s, i) => out + s + (i < values.length ? show(values[i]) : ''), ''),
  );
}

/** For trusted, fixed markup only (never model text). */
export const raw = (s: string): SafeHtml => new SafeHtml(s);

// R5: print first, system fonts, one colour per tier (always with the tier written next to it).
const CSS = `
@page { size: A4; margin: 18mm 16mm 20mm; }
:root { --p0: #b42318; --p1: #b54708; --p2: #175cd3; --p3: #475467; --line: #d0d5dd; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.45 -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; color: #101828; margin: 0 auto; max-width: 180mm; padding: 12mm 0; }
h1 { font-size: 20pt; margin: 0 0 2mm; }
h2 { font-size: 13pt; margin: 8mm 0 3mm; padding-bottom: 1mm; border-bottom: 1px solid var(--line); break-after: avoid; }
h3 { font-size: 11pt; margin: 5mm 0 2mm; break-after: avoid; }
.meta { color: #475467; margin: 0 0 6mm; }
table { border-collapse: collapse; width: 100%; margin: 2mm 0 4mm; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
th, td { border-bottom: 1px solid var(--line); padding: 1.5mm 2mm; text-align: left; vertical-align: top; }
th { font-weight: 600; background: #f2f4f7; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.tier { display: inline-block; min-width: 9mm; padding: 0 1.5mm; border-radius: 1mm; color: #fff; font-weight: 600; text-align: center; }
.tier-p0 { background: var(--p0); } .tier-p1 { background: var(--p1); } .tier-p2 { background: var(--p2); } .tier-p3 { background: var(--p3); }
svg.matrix { display: block; width: 120mm; margin: 2mm auto 4mm; break-inside: avoid; font-size: 11px; }
svg.matrix .cell { fill: #f9fafb; stroke: var(--line); }
svg.matrix .tick { fill: #475467; } svg.matrix .axis { fill: #101828; font-weight: 600; }
svg.matrix .dot { stroke: #fff; stroke-width: 1.5; } svg.matrix .dot-n { fill: #fff; font-size: 9px; font-weight: 600; }
svg.matrix .tier-p0 { fill: var(--p0); } svg.matrix .tier-p1 { fill: var(--p1); } svg.matrix .tier-p2 { fill: var(--p2); } svg.matrix .tier-p3 { fill: var(--p3); }
.ai-note { border: 1px solid var(--line); border-left: 3pt solid #6941c6; background: #f9fafb; padding: 2mm 3mm; margin: 2mm 0 4mm; break-inside: avoid; }
.ai-note .ai-label { font-weight: 600; margin: 0 0 1mm; color: #53389e; }
code { font: 9.5pt ui-monospace, Menlo, Consolas, monospace; }
ul, ol { padding-left: 6mm; }
@media print { body { padding: 0; max-width: none; } a { color: inherit; text-decoration: none; } }
`;

/** One self-contained page; css replaces the report style, script is trusted fixed code. */
export function page(
  title: string,
  body: SafeHtml,
  opts: { css?: string; script?: string } = {},
): string {
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escape(title)}</title>`,
    `<style>${opts.css ?? CSS}</style>`,
    '</head>',
    `<body>\n${body.value}${opts.script === undefined ? '' : `\n<script>${opts.script}</script>`}\n</body>`,
    '</html>',
    '',
  ].join('\n');
}
