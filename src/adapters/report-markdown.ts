// Markdown audit report (03 §4.1). The HTML one is report-html.ts, from the same model.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixed } from '../core/report/format.js';
import { DIMENSION_LABEL } from '../core/report/labels.js';
import type { FlakeModel, FlakeRow } from '../core/report/flake.js';
import type { AuditModel } from '../core/report/model.js';
import type { ChangeRow, MonthlyModel } from '../core/report/monthly.js';
import { BakeVerifyError } from '../errors.js';

const pad = (n: number): string => String(n).padStart(2, '0');

/** Local calendar date, YYYY-MM-DD (decisions.md: display in local time). */
export function localDate(d: Date): string {
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local time with its UTC offset, for report headers. */
export function localTime(iso: string): string {
  const d = new Date(iso);
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${localDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())} (UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)})`;
}

const cell = (s: string): string => s.replace(/\|/g, '\\|');
const table = (headers: string[], rows: string[][]): string =>
  [headers, headers.map(() => '---'), ...rows]
    .map((r) => `| ${r.map(cell).join(' | ')} |`)
    .join('\n');
const label = (name: string, id: string): string => `${name} (\`${id}\`)`;

/** 5 × 5 grid of feature numbers by cell (impact 5 at the top), then the legend (03 §4.1 §2). */
function riskMatrix(m: AuditModel): string {
  const steps = [1, 2, 3, 4, 5];
  const grid = table(
    ['Impact \\ Likelihood', ...steps.map(String)],
    [...steps].reverse().map((i) => [
      String(i),
      ...steps.map((l) =>
        m.matrix
          .filter((p) => p.cell.impact === i && p.cell.likelihood === l)
          .map((p) => String(p.n))
          .join(', '),
      ),
    ]),
  );
  const legend = table(
    ['#', 'Feature', 'Tier', 'Impact', 'Likelihood'],
    m.matrix.map((p) => [
      String(p.n),
      label(p.name, p.featureId),
      p.tier,
      fixed(p.impact, 1),
      fixed(p.likelihood, 1),
    ]),
  );
  return `Each number is a feature (legend below), in the cell of its impact and likelihood rounded half up. The HTML and PDF plot the exact values, coloured by tier.\n\n${grid}\n\n${legend}`;
}

export const AI_BOX = 'AI-assisted note — reviewed by consultant';
// One line per item: model text cannot add a heading or end the quote.
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const aiBox = (lines: string[]) =>
  [`**${AI_BOX}**`, '', ...lines].map((l) => (l === '' ? '>' : `> ${l}`)).join('\n');

/** Section 3 with --ai: the P0/P1 rationale, AI in the box and computed outside it (G2). */
function rationale(ai: NonNullable<AuditModel['ai']>): string {
  if (ai.rationale.length === 0) return 'No P0 or P1 features.';
  return ai.rationale
    .map((r) => {
      const head = `**${label(r.name, r.featureId)}, ${r.tier}**`;
      if (r.source === 'computed') return `${head}\n\n${r.text}`;
      const questions =
        r.questions.length === 0
          ? []
          : ['', 'Ask the client:', '', ...r.questions.map((q) => `- ${oneLine(q)}`)];
      return `${head}\n\n${aiBox([oneLine(r.text), ...questions])}`;
    })
    .join('\n\n');
}

export const aiUsedLine = (u: NonNullable<AuditModel['ai']>['used'][number]) =>
  `${u.task}: AI-assisted (model: ${u.model}, prompt ${u.version})`;

/** Section 5 from ingested results (03 §4.1 §5): the summary, the top 10 flaky tests, slow tests. */
function suiteHealth(s: NonNullable<AuditModel['suiteHealth']>): string {
  const top =
    s.top.length === 0
      ? 'No test is at investigate or quarantine.'
      : table(
          ['Status', 'Tier', 'Flaky', 'Rate', 'Category', 'p95', 'Test'],
          s.top.map((r) => [
            r.status,
            r.tier ?? '-',
            r.flaky,
            r.rate,
            r.category ?? '-',
            r.p95 === null ? '-' : `${r.p95}${r.slow ? ' slow' : ''}`,
            r.test,
          ]),
        );
  const slow =
    s.slow.length === 0
      ? 'None.'
      : table(
          ['Test', 'p95'],
          s.slow.map((x) => [x.test, x.p95]),
        );
  return [
    s.summary.map((b) => `- ${b}`).join('\n'),
    `### Flaky tests (top 10)\n\n${top}`,
    `### Slow tests\n\n${slow}`,
  ].join('\n\n');
}

export const GAPS_INTRO =
  'P0/P1 features where some or all paths have no tests (Test coverage gap 3 or more).';
export const dim = (k: string) => (DIMENSION_LABEL as Record<string, string>)[k] ?? k;
/** The tier table's Notes cell: why the tier was raised, then the feature's data notes. */
export const notes = (r: AuditModel['tierTable'][number]) =>
  [r.raised, ...r.notes.map((n) => `${n.charAt(0).toUpperCase()}${n.slice(1)}`)]
    .filter((n) => n !== null)
    .join(' ') || '-';

export function renderAuditMarkdown(m: AuditModel): string {
  const ai = m.ai;
  // Sections are numbered as they appear: section 5 is left out without results.
  let n = 0;
  const h = (title: string) => `## ${String(++n)}. ${title}`;
  const sections = [
    `# Risk audit: ${m.projectName}`,
    `Generated ${localTime(m.generatedAt)} by bake-verify.`,
    h('Executive summary'),
    m.summary.map((b) => `- ${b}`).join('\n'),
    ...(ai && ai.summary.length > 0 ? [aiBox(ai.summary.map((b) => `- ${oneLine(b)}`))] : []),
    h('Risk matrix'),
    riskMatrix(m),
    h('Tier table'),
    table(
      ['Feature', 'Score', 'Tier', 'Cadence', 'Notes'],
      m.tierTable.map((r) => [
        label(r.name, r.featureId),
        fixed(r.score, 1),
        r.tier,
        r.cadence,
        notes(r),
      ]),
    ),
    ...(ai ? ['### Rationale for P0 and P1 features', rationale(ai)] : []),
    h('Coverage gaps'),
    m.coverageGaps.length === 0
      ? 'None: every P0/P1 feature has matching tests on all its paths.'
      : `${GAPS_INTRO}\n\n${table(
          ['Feature', 'Tier', 'Test coverage gap', 'Meaning'],
          m.coverageGaps.map((g) => [
            label(g.name, g.featureId),
            g.tier,
            String(g.coverageGap),
            g.meaning,
          ]),
        )}`,
    ...(m.suiteHealth ? [h('Existing suite health'), suiteHealth(m.suiteHealth)] : []),
    h('Recommended plan'),
    m.plan.length === 0
      ? 'No P0 features.'
      : `P0 automation order (worst coverage first, then score):\n\n${m.plan
          .map(
            (p, i) =>
              `${String(i + 1)}. ${label(p.name, p.featureId)}: score ${fixed(p.score, 1)}, Test coverage gap ${String(p.coverageGap)}`,
          )
          .join('\n')}`,
    h('Method appendix'),
    '### Weights',
    table(
      ['Impact dimension', 'Weight'],
      Object.entries(m.appendix.impactWeights).map(([k, v]) => [dim(k), fixed(v, 2)]),
    ),
    table(
      ['Likelihood signal', 'Weight'],
      Object.entries(m.appendix.likelihoodWeights).map(([k, v]) => [dim(k), fixed(v, 2)]),
    ),
    '### Thresholds and formulas',
    m.appendix.rules.map((r) => `- ${r}`).join('\n'),
    '### Metric definitions',
    table(
      ['Metric', 'Definition'],
      m.appendix.metrics.map((x) => [x.metric, x.definition]),
    ),
    ...(ai
      ? [
          '### AI-assisted text',
          ai.used.length === 0
            ? 'None: no AI text in this report.'
            : ai.used.map((u) => `- ${aiUsedLine(u)}`).join('\n'),
        ]
      : []),
    '### Data notes',
    m.dataNotes.length === 0 ? 'None.' : m.dataNotes.map((n) => `- ${n}`).join('\n'),
  ];
  return `${sections.join('\n\n')}\n`;
}

/** Writes dir/fileName, creating dir. Without force, an existing report (maybe edited) is kept. */
export async function writeReport(
  dir: string,
  fileName: string,
  text: string | Uint8Array,
  opts: { force: boolean },
): Promise<string> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, fileName);
  try {
    await writeFile(path, text, { flag: opts.force ? 'w' : 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new BakeVerifyError(`Report already exists: ${path}`, 'Use --force to overwrite.');
    }
    throw err;
  }
  return path;
}

const p95Cell = (r: FlakeRow) => (r.p95 === null ? '-' : `${r.p95}${r.slow ? ' slow' : ''}`);
const actions = (rows: FlakeRow[]) => rows.map((r) => `- **${r.test}**: ${r.action}`).join('\n');

/** Flake report (03 §4 "Flake report sections"). */
export function renderFlakeMarkdown(m: FlakeModel): string {
  const cols = ['Tier', 'Flaky', 'Rate', 'Wilson', 'Category', 'p95', 'Test'];
  const cells = (r: FlakeRow) => [
    r.tier ?? '-',
    r.flaky,
    r.rate,
    r.wilson,
    r.category ?? '-',
    p95Cell(r),
    r.test,
  ];
  const sections = [
    `# Flake report: ${m.projectName}`,
    `Generated ${localTime(m.generatedAt)} by bake-verify. Window: last ${String(m.windowDays)} days.`,
    '## 1. Summary',
    m.summary.map((b) => `- ${b}`).join('\n'),
    '## 2. Escalations',
    m.escalations.length === 0
      ? 'None: no P0 test is at investigate or above.'
      : `${table(
          ['Status', ...cols],
          m.escalations.map((r) => [r.status, ...cells(r)]),
        )}\n\n${actions(m.escalations)}`,
    '## 3. Ranking',
    m.ranking.length === 0
      ? 'No test is at investigate or quarantine.'
      : `${table(
          ['Rank', 'Status', ...cols],
          m.ranking.map((r) => [String(r.rank), r.status, ...cells(r)]),
        )}\n\n${actions(m.ranking)}`,
    '## 4. Categories',
    m.categories.length === 0
      ? 'None.'
      : table(
          ['Category', 'Tests', 'Fix hint'],
          m.categories.map((c) => [c.category, String(c.tests), c.hint ?? '-']),
        ),
    '## 5. Slow tests',
    m.slow.length === 0
      ? 'None.'
      : table(
          ['Test', 'p95', 'Also timing out'],
          m.slow.map((s) => [s.test, s.p95, s.timeout ? 'yes: a strong flake predictor' : 'no']),
        ),
    '## 6. Insufficient data',
    m.insufficient.length === 0
      ? 'None.'
      : table(
          ['Test', 'Runs'],
          m.insufficient.map((t) => [t.test, String(t.runs)]),
        ),
    '## 7. Method',
    [
      `- ${m.method.wilson}`,
      `- Status: ${m.method.thresholds}`,
      `- Tests with fewer than ${String(m.method.minRuns)} runs in the ${String(m.method.windowDays)}-day window get no status.`,
      `- Slow: ${m.method.slowRule}.`,
      `- ${m.method.flakeRate}`,
    ].join('\n'),
    '### Data notes',
    m.dataNotes.length === 0 ? 'None.' : m.dataNotes.map((n) => `- ${n}`).join('\n'),
  ];
  return `${sections.join('\n\n')}\n`;
}

const KINDS = [
  ['new', 'new'],
  ['fixed', 'fixed'],
  ['still', 'still flaky'],
  ['unclear', 'not enough runs'],
] as const;

/** One row per changed test: its kind, tier, flaky/runs last and this month. */
export const monthlyChanges = (m: MonthlyModel): [string, ChangeRow][] =>
  KINDS.flatMap(([key, name]) => m.changes[key].map((r) => [name, r] as [string, ChangeRow]));

/** Monthly report (03 §4.2; decisions.md "Monthly report"). */
export function renderMonthlyMarkdown(m: MonthlyModel): string {
  const changes = monthlyChanges(m);
  const sections = [
    `# Monthly report: ${m.projectName}, ${m.month}${m.toDate ? ' (to date)' : ''}`,
    `Generated ${localTime(m.generatedAt)} by bake-verify. Compared with ${m.previous}.`,
    '## 1. Summary',
    [
      table(
        ['Metric', m.month, m.previous, 'Change'],
        m.summary.map((s) => [s.metric, s.now, s.last, s.change]),
      ),
      ...(m.timeToGreenNote === null ? [] : [`Mean time to green: ${m.timeToGreenNote}.`]),
      ...(m.openRed === null ? [] : [`main is red since ${localTime(m.openRed.since)}.`]),
    ].join('\n\n'),
    '## 2. New, fixed and still-flaky tests',
    changes.length === 0
      ? 'None: no test was flaky in either month.'
      : table(
          ['Change', 'Tier', `Flaky ${m.previous}`, `Flaky ${m.month}`, 'Test'],
          changes.map(([kind, r]) => [kind, r.tier ?? '-', r.last, r.now, r.test]),
        ),
    '## 3. Escalations',
    m.escalations.length === 0
      ? 'None: no P0 test was flaky or failing.'
      : m.escalations.map((e) => `- **${e.test}**: ${e.reason}`).join('\n'),
    '## 4. Coverage added this month',
    m.coverage === null
      ? 'n/a: git history is not available.'
      : m.coverage.length === 0
        ? 'No spec files were added.'
        : m.coverage.map((c) => `- ${c.tier ?? 'No feature'}: ${c.files.join(', ')}`).join('\n'),
    "## 5. Next month's focus",
    m.focus.map((f) => `- ${f}`).join('\n'),
    '## 6. Method',
    m.method.map((t) => `- ${t}`).join('\n'),
    '### Data notes',
    m.dataNotes.length === 0 ? 'None.' : m.dataNotes.map((n) => `- ${n}`).join('\n'),
  ];
  return `${sections.join('\n\n')}\n`;
}
