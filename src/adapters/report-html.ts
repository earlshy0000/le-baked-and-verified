// HTML audit report (03 §4.1), from the same AuditModel as the Markdown one.
import { fixed } from '../core/report/format.js';
import type { FlakeModel, FlakeRow } from '../core/report/flake.js';
import type { AuditModel } from '../core/report/model.js';
import type { MonthlyModel } from '../core/report/monthly.js';
import type { Tier } from '../core/risk/types.js';
import { html, page, type SafeHtml } from './render.js';
import { matrixSvg } from './matrix-svg.js';
import {
  AI_BOX,
  aiUsedLine,
  dim,
  GAPS_INTRO,
  localTime,
  monthlyChanges,
  notes,
} from './report-markdown.js';

/** Model text is written for Markdown: its `code` spans become <code>, everything else is escaped. */
const md = (text: string) =>
  text.split('`').map((part, i) => (i % 2 === 1 ? html`<code>${part}</code>` : html`${part}`));
const tier = (t: Tier) => html`<span class="tier tier-${t.toLowerCase()}">${t}</span>`;
const feature = (name: string, id: string) => html`${name} (<code>${id}</code>)`;
const num = (v: string) => html`<td class="num">${v}</td>`;

function table(headers: (string | { num: string })[], rows: SafeHtml[]): SafeHtml {
  const head = headers.map((h) =>
    typeof h === 'string' ? html`<th>${h}</th>` : html`<th class="num">${h.num}</th>`,
  );
  return html`<table>
<thead><tr>${head}</tr></thead>
<tbody>
${rows.map((r) => html`<tr>${r}</tr>\n`)}</tbody>
</table>`;
}

const list = (items: string[]) => html`<ul>\n${items.map((i) => html`<li>${md(i)}</li>\n`)}</ul>`;

const aiBox = (body: SafeHtml) =>
  html`<div class="ai-note"><p class="ai-label">${AI_BOX}</p>\n${body}</div>`;

/** Section 3 with --ai: the P0/P1 rationale, AI in the box and computed outside it (G2). */
function rationale(ai: NonNullable<AuditModel['ai']>): SafeHtml {
  if (ai.rationale.length === 0) return html`<p>No P0 or P1 features.</p>`;
  return html`${ai.rationale.map((r) => {
    const head = html`<p><strong>${feature(r.name, r.featureId)}</strong>, ${tier(r.tier)}</p>`;
    if (r.source === 'computed') {
      return html`${head}\n<p>${md(r.text)}</p>\n`;
    }
    const questions =
      r.questions.length === 0 ? html`` : html`<p>Ask the client:</p>\n${list(r.questions)}`;
    return html`${head}\n${aiBox(html`<p>${md(r.text)}</p>\n${questions}`)}\n`;
  })}`;
}

function tierTable(m: AuditModel): SafeHtml {
  return table(
    ['Feature', { num: 'Score' }, 'Tier', 'Cadence', 'Notes'],
    m.tierTable.map(
      (r) =>
        html`<td>${feature(r.name, r.featureId)}</td>${num(fixed(r.score, 1))}<td>${tier(r.tier)}</td><td>${md(r.cadence)}</td><td>${notes(r)}</td>`,
    ),
  );
}

function coverageGaps(m: AuditModel): SafeHtml {
  if (m.coverageGaps.length === 0) {
    return html`<p>None: every P0/P1 feature has matching tests on all its paths.</p>`;
  }
  return html`<p>${GAPS_INTRO}</p>
${table(
  ['Feature', 'Tier', { num: 'Test coverage gap' }, 'Meaning'],
  m.coverageGaps.map(
    (g) =>
      html`<td>${feature(g.name, g.featureId)}</td><td>${tier(g.tier)}</td>${num(String(g.coverageGap))}<td>${g.meaning}</td>`,
  ),
)}`;
}

function plan(m: AuditModel): SafeHtml {
  if (m.plan.length === 0) return html`<p>No P0 features.</p>`;
  const items = m.plan.map(
    (p) =>
      html`<li>${feature(p.name, p.featureId)}: score ${fixed(p.score, 1)}, Test coverage gap ${String(p.coverageGap)}</li>\n`,
  );
  return html`<p>P0 automation order (worst coverage first, then score):</p>
<ol class="plan">
${items}</ol>`;
}

function appendix(m: AuditModel): SafeHtml {
  const weights = (title: string, w: Record<string, number>) =>
    table(
      [title, { num: 'Weight' }],
      Object.entries(w).map(([k, v]) => html`<td>${dim(k)}</td>${num(fixed(v, 2))}`),
    );
  return html`<h3>Weights</h3>
${weights('Impact dimension', m.appendix.impactWeights)}
${weights('Likelihood signal', m.appendix.likelihoodWeights)}
<h3>Thresholds and formulas</h3>
${list(m.appendix.rules)}
<h3>Metric definitions</h3>
${table(
  ['Metric', 'Definition'],
  m.appendix.metrics.map((x) => html`<td>${x.metric}</td><td>${x.definition}</td>`),
)}
${
  m.ai
    ? html`<h3>AI-assisted text</h3>
${m.ai.used.length === 0 ? html`<p>None: no AI text in this report.</p>` : list(m.ai.used.map(aiUsedLine))}
`
    : null
}<h3>Data notes</h3>
${m.dataNotes.length === 0 ? html`<p>None.</p>` : list(m.dataNotes)}`;
}

function suiteHealth(s: NonNullable<AuditModel['suiteHealth']>): SafeHtml {
  return html`${list(s.summary)}
<h3>Flaky tests (top 10)</h3>
${
  s.top.length === 0
    ? html`<p>No test is at investigate or quarantine.</p>`
    : table(
        ['Status', 'Tier', { num: 'Flaky' }, { num: 'Rate' }, 'Category', { num: 'p95' }, 'Test'],
        s.top.map(
          (r) =>
            html`<td>${r.status}</td><td>${r.tier === null ? '-' : tier(r.tier)}</td>${num(r.flaky)}${num(r.rate)}<td>${r.category ?? '-'}</td>${p95Cell(r)}<td>${r.test}</td>`,
        ),
      )
}
<h3>Slow tests</h3>
${
  s.slow.length === 0
    ? html`<p>None.</p>`
    : table(
        ['Test', { num: 'p95' }],
        s.slow.map((x) => html`<td>${x.test}</td>${num(x.p95)}`),
      )
}`;
}

export function renderAuditHtml(m: AuditModel): string {
  // Sections are numbered as they appear: section 5 is left out without results.
  let n = 0;
  const h = (title: string) => `${String(++n)}. ${title}`;
  const body = html`<h1>Risk audit: ${m.projectName}</h1>
<p class="meta">Generated ${localTime(m.generatedAt)} by bake-verify.</p>

<h2>${h('Executive summary')}</h2>
${list(m.summary)}
${m.ai && m.ai.summary.length > 0 ? aiBox(list(m.ai.summary)) : null}

<h2>${h('Risk matrix')}</h2>
${matrixSvg(m.matrix)}
${table(
  [{ num: '#' }, 'Feature', 'Tier', { num: 'Impact' }, { num: 'Likelihood' }],
  m.matrix.map(
    (p) =>
      html`${num(String(p.n))}<td>${feature(p.name, p.featureId)}</td><td>${tier(p.tier)}</td>${num(fixed(p.impact, 1))}${num(fixed(p.likelihood, 1))}`,
  ),
)}

<h2>${h('Tier table')}</h2>
${tierTable(m)}
${m.ai ? html`<h3>Rationale for P0 and P1 features</h3>\n${rationale(m.ai)}` : null}

<h2>${h('Coverage gaps')}</h2>
${coverageGaps(m)}

${m.suiteHealth ? html`<h2>${h('Existing suite health')}</h2>\n${suiteHealth(m.suiteHealth)}\n` : null}
<h2>${h('Recommended plan')}</h2>
${plan(m)}

<h2>${h('Method appendix')}</h2>
${appendix(m)}`;
  return page(`Risk audit: ${m.projectName}`, body);
}

const p95Cell = (r: FlakeRow) =>
  html`<td class="num">${r.p95 === null ? '-' : `${r.p95}${r.slow ? ' slow' : ''}`}</td>`;
const flakeCells = (r: FlakeRow) =>
  html`<td>${r.tier === null ? '-' : tier(r.tier)}</td>${num(r.flaky)}${num(r.rate)}${num(r.wilson)}<td>${r.category ?? '-'}</td>${p95Cell(r)}<td>${r.test}</td>`;
const flakeCols = [
  'Tier',
  { num: 'Flaky' },
  { num: 'Rate' },
  { num: 'Wilson' },
  'Category',
  { num: 'p95' },
  'Test',
];
const actionList = (rows: FlakeRow[]) =>
  html`<ul>\n${rows.map((r) => html`<li><strong>${r.test}</strong>: ${r.action}</li>\n`)}</ul>`;

/** Flake report (03 §4 "Flake report sections"), from the same model as the Markdown one. */
export function renderFlakeHtml(m: FlakeModel): string {
  const body = html`<h1>Flake report: ${m.projectName}</h1>
<p class="meta">Generated ${localTime(m.generatedAt)} by bake-verify. Window: last ${String(m.windowDays)} days.</p>

<h2>1. Summary</h2>
${list(m.summary)}

<h2>2. Escalations</h2>
${
  m.escalations.length === 0
    ? html`<p>None: no P0 test is at investigate or above.</p>`
    : html`${table(
        ['Status', ...flakeCols],
        m.escalations.map((r) => html`<td>${r.status}</td>${flakeCells(r)}`),
      )}
${actionList(m.escalations)}`
}

<h2>3. Ranking</h2>
${
  m.ranking.length === 0
    ? html`<p>No test is at investigate or quarantine.</p>`
    : html`${table(
        [{ num: 'Rank' }, 'Status', ...flakeCols],
        m.ranking.map((r) => html`${num(String(r.rank))}<td>${r.status}</td>${flakeCells(r)}`),
      )}
${actionList(m.ranking)}`
}

<h2>4. Categories</h2>
${
  m.categories.length === 0
    ? html`<p>None.</p>`
    : table(
        ['Category', { num: 'Tests' }, 'Fix hint'],
        m.categories.map(
          (c) => html`<td>${c.category}</td>${num(String(c.tests))}<td>${md(c.hint ?? '-')}</td>`,
        ),
      )
}

<h2>5. Slow tests</h2>
${
  m.slow.length === 0
    ? html`<p>None.</p>`
    : table(
        ['Test', { num: 'p95' }, 'Also timing out'],
        m.slow.map(
          (s) =>
            html`<td>${s.test}</td>${num(s.p95)}<td>${s.timeout ? 'yes: a strong flake predictor' : 'no'}</td>`,
        ),
      )
}

<h2>6. Insufficient data</h2>
${
  m.insufficient.length === 0
    ? html`<p>None.</p>`
    : table(
        ['Test', { num: 'Runs' }],
        m.insufficient.map((t) => html`<td>${t.test}</td>${num(String(t.runs))}`),
      )
}

<h2>7. Method</h2>
${list([
  m.method.wilson,
  `Status: ${m.method.thresholds}`,
  `Tests with fewer than ${String(m.method.minRuns)} runs in the ${String(m.method.windowDays)}-day window get no status.`,
  `Slow: ${m.method.slowRule}.`,
  m.method.flakeRate,
])}
<h3>Data notes</h3>
${m.dataNotes.length === 0 ? html`<p>None.</p>` : list(m.dataNotes)}`;
  return page(`Flake report: ${m.projectName}`, body);
}

/** Monthly report (03 §4.2), from the same model as the Markdown one. */
export function renderMonthlyHtml(m: MonthlyModel): string {
  const changes = monthlyChanges(m);
  const coverage = m.coverage;
  const body = html`<h1>Monthly report: ${m.projectName}, ${m.month}${m.toDate ? ' (to date)' : ''}</h1>
<p class="meta">Generated ${localTime(m.generatedAt)} by bake-verify. Compared with ${m.previous}.</p>

<h2>1. Summary</h2>
${table(
  ['Metric', { num: m.month }, { num: m.previous }, { num: 'Change' }],
  m.summary.map((s) => html`<td>${s.metric}</td>${num(s.now)}${num(s.last)}${num(s.change)}`),
)}
${m.timeToGreenNote === null ? '' : html`<p>Mean time to green: ${m.timeToGreenNote}.</p>`}
${m.openRed === null ? '' : html`<p>main is red since ${localTime(m.openRed.since)}.</p>`}

<h2>2. New, fixed and still-flaky tests</h2>
${
  changes.length === 0
    ? html`<p>None: no test was flaky in either month.</p>`
    : table(
        ['Change', 'Tier', { num: `Flaky ${m.previous}` }, { num: `Flaky ${m.month}` }, 'Test'],
        changes.map(
          ([kind, r]) =>
            html`<td>${kind}</td><td>${r.tier === null ? '-' : tier(r.tier)}</td>${num(r.last)}${num(r.now)}<td>${r.test}</td>`,
        ),
      )
}

<h2>3. Escalations</h2>
${
  m.escalations.length === 0
    ? html`<p>None: no P0 test was flaky or failing.</p>`
    : html`<ul>\n${m.escalations.map((e) => html`<li><strong>${e.test}</strong>: ${e.reason}</li>\n`)}</ul>`
}

<h2>4. Coverage added this month</h2>
${
  coverage === null
    ? html`<p>n/a: git history is not available.</p>`
    : coverage.length === 0
      ? html`<p>No spec files were added.</p>`
      : table(
          ['Tier', 'Spec files'],
          coverage.map(
            (c) =>
              html`<td>${c.tier === null ? 'No feature' : tier(c.tier)}</td><td>${c.files.join(', ')}</td>`,
          ),
        )
}

<h2>5. Next month's focus</h2>
${list(m.focus)}

<h2>6. Method</h2>
${list(m.method)}
<h3>Data notes</h3>
${m.dataNotes.length === 0 ? html`<p>None.</p>` : list(m.dataNotes)}`;
  return page(`Monthly report: ${m.projectName}, ${m.month}`, body);
}
