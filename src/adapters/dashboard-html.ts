// The local dashboard (03 §4.5; decisions.md "Dashboard"): one self-contained dark page. Every
// period of every project is rendered here; the script only switches which one is shown.
import { hours, pct } from '../core/report/format.js';
import type { Card, DashboardPeriod, DashboardProject, TestRow } from '../core/dashboard/model.js';
import { localDate, localTime } from './report-markdown.js';
import { html, page, raw, type SafeHtml } from './render.js';

export interface DashboardPage {
  generatedAt: string;
  projects: DashboardProject[];
}

const DEFAULT_PERIOD = '30d';
const W = 100;
const H = 32;
const r1 = (v: number) => String(Math.round(v * 10) / 10);

/** A sparkline from 0 to the max: one line per run of points, a dot for a lone point. */
export function sparkline(values: readonly (number | null)[]): SafeHtml {
  const max = Math.max(0, ...values.map((v) => v ?? 0)) || 1;
  const x = (i: number) => (values.length === 1 ? W / 2 : (i / (values.length - 1)) * W);
  const y = (v: number) => H - 2 - (v / max) * (H - 4);
  const runs: [number, number][][] = [];
  let cur: [number, number][] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (cur.length > 0) runs.push(cur);
      cur = [];
    } else cur.push([x(i), y(v)]);
  });
  if (cur.length > 0) runs.push(cur);
  const marks = runs.map((pts) => {
    if (pts.length === 1) {
      const [px, py] = pts[0] ?? [0, 0];
      return html`<circle class="pt" cx="${r1(px)}" cy="${r1(py)}" r="1.6"/>`;
    }
    const line = pts.map(([px, py], i) => `${i === 0 ? 'M' : 'L'}${r1(px)} ${r1(py)}`).join('');
    const first = pts[0]?.[0] ?? 0;
    const last = pts[pts.length - 1]?.[0] ?? 0;
    return html`<path class="area" d="${`${line}L${r1(last)} ${String(H)}L${r1(first)} ${String(H)}Z`}"/><path class="line" d="${line}"/>`;
  });
  return html`<svg class="spark" viewBox="0 0 ${String(W)} ${String(H)}" preserveAspectRatio="none" aria-hidden="true">${marks}</svg>`;
}

// Our mark: a loaf with a check, in the amber accent.
const LOGO = raw(
  '<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 17c0-6 5-10 11-10s11 4 11 10v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z" fill="#e8a33d"/><path d="M11 18l4 4 7-8" fill="none" stroke="#1a1206" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
);

const tierClass = (t: string | null) => (t === null ? 'tier-none' : `tier-${t.toLowerCase()}`);

function card(c: Card, label: string): SafeHtml {
  const chg =
    c.change === null
      ? null
      : html`<span class="chg${c.trend === null ? '' : ` ${c.trend}`}">${c.change}</span>`;
  return html`<div class="card card-${c.key}" role="button" tabindex="0" data-view-btn="c:${c.key}" aria-pressed="false">
<p class="card-h"><span class="dot"></span>${c.label}</p>
<p class="val">${c.value}${chg}</p>
<p class="prev">${c.previous === null ? label : `${label}: ${c.previous}`}</p>
${sparkline(c.spark)}
</div>`;
}

const link = (href: string, text: SafeHtml | string) =>
  html`<a href="${href}" target="_blank" rel="noopener">${text}</a>`;

const STATUS: Record<TestRow['status'], string> = {
  'insufficient-data': 'not enough runs',
  stable: 'stable',
  investigate: 'investigate',
  quarantine: 'quarantine',
};

function testTable(tests: TestRow[], empty: string): SafeHtml {
  if (tests.length === 0) return html`<p class="empty">${empty}</p>`;
  const list = (items: string[]) => html`<ul>${items.map((x) => html`<li>${x}</li>`)}</ul>`;
  return html`<p class="row head"><span>Test</span><span>Tier</span><span class="num">Runs</span><span class="num">Pass rate</span><span class="num">Flake rate</span><span>Status</span><span class="num">p95</span></p>
${tests.map(
  (t) =>
    html`<details class="test"><summary class="row"><span><span class="t">${t.title}</span><span class="file">${t.file}</span></span><span>${t.tier ?? '-'}</span><span class="num">${String(t.runs)}</span><span class="num">${pct(t.passRate)} <span class="muted">${String(t.passed)} of ${String(t.runs)}</span></span><span class="num">${pct(t.flakeRate)}</span><span><span class="badge ${t.status}">${STATUS[t.status]}</span></span><span class="num">${t.p95Ms === null ? '-' : `${String(Math.round(t.p95Ms))} ms`}</span></summary>
<div class="why"><div><h4>Why</h4>${list(t.why)}</div><div><h4>What to do</h4>${list(t.todo)}${
      t.flakes.length === 0
        ? ''
        : html`<p class="muted">Flaky runs to reproduce:</p><ul class="flakes">${t.flakes.map(
            (f) =>
              html`<li>${f.startedAt === null ? 'unknown time' : localTime(f.startedAt)} on <code>${f.commit}</code></li>`,
          )}</ul>`
    }${t.lastError === null ? '' : html`<p class="muted">Last error:</p><pre class="err">${t.lastError}</pre>`}</div></div>
</details>\n`,
)}`;
}

const panelOf = (view: string, title: SafeHtml | string, sub: string, body: SafeHtml) =>
  html`<div class="panel" data-view="${view}" hidden>
<h2>${title}</h2><p class="sub">${sub}</p>
${body}
</div>`;

const tests = (n: number) => `${String(n)} ${n === 1 ? 'test' : 'tests'} in this period`;

function details(p: DashboardProject, period: DashboardPeriod): SafeHtml {
  const d = period.details;
  const byPass = [...d.tests].sort(
    (a, b) => (a.passRate ?? 1) - (b.passRate ?? 1) || a.title.localeCompare(b.title),
  );
  const flaky = d.tests.filter((t) => t.flakyRuns > 0);
  const features = p.features.map((f) => {
    const ids = new Set(f.testIds);
    const mine = d.tests.filter((t) => ids.has(t.id));
    return panelOf(
      `f:${f.id}`,
      html`${f.name} <span class="tier-w">${f.tier ?? 'no tier'}</span>`,
      tests(mine.length),
      testTable(mine, 'No tests of this feature ran in this period.'),
    );
  });
  const runs =
    d.runs.length === 0
      ? html`<p class="empty">No runs in this period.</p>`
      : html`<p class="row runs head"><span>Started</span><span>Branch</span><span>Commit</span><span>CI</span><span class="num">Passed</span></p>
${d.runs.map(
  (r) =>
    html`<details class="test"><summary class="row runs"><span>${r.startedAt === null ? '-' : localTime(r.startedAt)}</span><span>${r.branch ?? '-'}</span><span>${r.commitUrl === null ? html`<code>${r.commit}</code>` : link(r.commitUrl, html`<code>${r.commit}</code>`)}</span><span>${r.ciUrl === null ? html`<span class="muted">-</span>` : link(r.ciUrl, 'CI run')}</span><span class="num">${String(r.passed)} of ${String(r.executed)}</span></summary>
<div class="detail">${
      r.problems.length === 0
        ? html`<p class="ok">All ${String(r.executed)} passed.</p>`
        : html`<ul class="probs">${r.problems.map(
            (p) =>
              html`<li><span class="badge ${p.outcome}">${p.outcome}</span> <span class="t">${p.title}</span><span class="file">${p.file}</span><span class="muted">${String(p.attempts)} ${p.attempts === 1 ? 'attempt' : 'attempts'}</span>${p.error === null ? '' : html`<pre class="err">${p.error}</pre>`}</li>`,
          )}</ul>`
    }</div>
</details>\n`,
)}`;
  const red =
    d.episodes.length === 0
      ? html`<p class="empty">Main was not red in this period.</p>`
      : html`<p class="row red head"><span>Red since</span><span>Green again</span><span class="num">Time to green</span></p>
${d.episodes.map(
  (e) =>
    html`<details class="test"><summary class="row red"><span>${localTime(e.start)}</span><span>${e.end === null ? 'still red' : localTime(e.end)}</span><span class="num">${hours(e.hours)}</span></summary>
<div class="detail">${
      e.red.length === 0
        ? html`<p class="muted">No failing test was stored for the run that turned main red.</p>`
        : html`<p class="muted">Turned red by:</p><ul>${e.red.map((t) => html`<li>${t}</li>`)}</ul><p class="muted">Open that run under Runs for the errors${e.runUrl === null ? '' : html`, or its ${link(e.runUrl, 'CI run')}`}.</p>`
    }</div>
</details>\n`,
)}`;
  return html`<div class="details" data-period="${period.key}"${raw(period.key === DEFAULT_PERIOD ? '' : ' hidden')}>
${features}
${panelOf('c:passRate', 'Tests by pass rate', `${tests(d.tests.length)}, lowest pass rate first`, testTable(byPass, 'No tests ran in this period.'))}
${panelOf('c:flakeRate', 'Flaky tests', `${String(flaky.length)} of ${tests(d.tests.length)} were flaky at least once`, testTable(flaky, 'No flaky tests in this period.'))}
${panelOf('c:runs', 'Runs', d.runTotal > d.runs.length ? `the ${String(d.runs.length)} newest of ${String(d.runTotal)} runs` : `${String(d.runTotal)} runs, newest first`, runs)}
${panelOf('c:timeToGreen', 'Red to green on main', 'each stretch from the first failing run on main to the next run where everything passed', red)}
</div>`;
}

function projectSection(p: DashboardProject, i: number): SafeHtml {
  const periods = p.periods.map(
    (
      period,
    ) => html`<div class="cards" data-period="${period.key}"${raw(period.key === DEFAULT_PERIOD ? '' : ' hidden')}>
${period.cards.map((c) => card(c, period.label))}
</div>
${details(p, period)}`,
  );
  const since =
    p.firstRun === null
      ? 'No runs yet: run bake-verify ingest <report> first.'
      : `${String(p.runCount)} runs since ${localDate(new Date(p.firstRun))}`;
  return html`<section class="project" data-project="${String(i)}"${raw(i === 0 ? '' : ' hidden')}>
<header class="top">
<div><p class="crumb">Dashboard / ${p.name}</p><h1>${p.name}</h1><p class="sub">${since}</p></div>
<div class="switch" role="group" aria-label="Period">${['7d', '30d', '90d', 'all'].map(
    (k) =>
      html`<button type="button" data-period-btn="${k}" aria-pressed="${k === DEFAULT_PERIOD ? 'true' : 'false'}">${k === 'all' ? 'All' : k}</button>`,
  )}</div>
</header>
${periods}
</section>`;
}

export function renderDashboardHtml(m: DashboardPage): string {
  const side = m.projects.map(
    (p, i) => html`<li>
<button type="button" class="proj" data-project-btn="${String(i)}" aria-pressed="${i === 0 ? 'true' : 'false'}">
<span>${p.name}</span>
<span class="n">${String(p.runCount)}</span>
</button>
<ul class="features">${p.features.map(
      (f) =>
        html`<li><button type="button" class="feat" data-view-btn="f:${f.id}" data-in="${String(i)}" aria-pressed="false"><span class="dot ${tierClass(f.tier)}"></span>${f.name}<span class="tier-w">${f.tier ?? 'no tier'}</span></button></li>`,
    )}</ul>
</li>`,
  );
  const body = html`<div class="app">
<aside class="side">
<div class="brand">${LOGO}<span>Baked &amp; Verified</span></div>
<p class="side-h">Projects</p>
<ul class="projects">${side}</ul>
<p class="side-foot">Local dashboard<br>${localDate(new Date(m.generatedAt))}</p>
</aside>
<main>${m.projects.map((p, i) => projectSection(p, i))}</main>
</div>`;
  return page('Baked & Verified dashboard', body, { css: CSS, script: SCRIPT });
}

const SCRIPT = `
(() => {
  const pick = (attr, value) => {
    document.querySelectorAll('[' + attr + ']').forEach((el) => { el.hidden = el.getAttribute(attr) !== value; });
    document.querySelectorAll('[' + attr + '-btn]').forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute(attr + '-btn') === value)));
  };
  // One panel at a time under the cards: a feature's tests or a card's details; a second click closes it.
  let view = null;
  const open = (v) => {
    view = view === v ? null : v;
    document.querySelectorAll('[data-view]').forEach((el) => { el.hidden = el.dataset.view !== view; });
    document.querySelectorAll('[data-view-btn]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.viewBtn === view)));
    const shown = [...document.querySelectorAll('[data-view]')].find((el) => el.offsetParent !== null);
    if (shown) shown.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  document.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    const v = t ? t.closest('[data-view-btn]') : null;
    if (v) {
      if (v.dataset.in) pick('data-project', v.dataset.in);
      open(v.dataset.viewBtn);
      return;
    }
    const b = t ? t.closest('button') : null;
    if (!b) return;
    if (b.dataset.periodBtn) pick('data-period', b.dataset.periodBtn);
    if (b.dataset.projectBtn) pick('data-project', b.dataset.projectBtn);
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (t && t.getAttribute('role') === 'button' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); t.click(); }
  });
})();
`;

// Dark first (decisions.md "Dashboard"); tiers always carry the tier in words too.
const CSS = `
:root { --bg: #0b0b0c; --panel: #131315; --panel2: #18181b; --line: #26262b; --text: #ececee; --muted: #8b8b94;
  --accent: #e8a33d; --good: #3ccf91; --bad: #f2606b;
  --p0: #f2606b; --p1: #e8a33d; --p2: #6c8cff; --p3: #8b8b94; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.45 -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; }
button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; }
[hidden] { display: none !important; }
.app { display: grid; grid-template-columns: 240px 1fr; min-height: 100vh; }
.side { border-right: 1px solid var(--line); padding: 20px 14px; display: flex; flex-direction: column; gap: 6px; }
.brand { display: flex; align-items: center; gap: 10px; font: 600 16px ui-monospace, Menlo, Consolas, monospace; padding: 0 8px 18px; }
.logo { width: 28px; height: 28px; }
.side-h { color: var(--muted); font-size: 11px; letter-spacing: .12em; text-transform: uppercase; margin: 0 8px 4px; }
.projects, .features { list-style: none; margin: 0; padding: 0; }
.proj { width: 100%; display: flex; justify-content: space-between; padding: 8px 10px; border-radius: 8px; }
.proj[aria-pressed="true"] { background: var(--panel2); }
.proj .n { color: var(--muted); font-variant-numeric: tabular-nums; }
.feat { width: 100%; display: flex; align-items: center; gap: 8px; padding: 5px 10px 5px 14px; color: #c9c9ce; border-radius: 8px; text-align: left; }
.feat:hover, .feat[aria-pressed="true"] { background: var(--panel2); color: var(--text); }
.tier-w { margin-left: auto; color: var(--muted); font-size: 12px; }
.dot { width: 8px; height: 8px; border-radius: 50%; flex: none; display: inline-block; background: var(--c, var(--muted)); }
.tier-p0 { --c: var(--p0); } .tier-p1 { --c: var(--p1); } .tier-p2 { --c: var(--p2); } .tier-p3 { --c: var(--p3); } .tier-none { --c: transparent; border: 1px solid var(--muted); }
.side-foot { margin-top: auto; color: var(--muted); font-size: 12px; padding: 12px 8px 0; border-top: 1px solid var(--line); }
main { padding: 28px 32px; min-width: 0; }
.top { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; margin-bottom: 20px; }
.crumb { color: var(--muted); margin: 0; font-size: 13px; }
h1 { margin: 2px 0; font-size: 28px; letter-spacing: -.01em; }
.sub { margin: 0; color: #b5b5bc; }
.switch { display: flex; gap: 2px; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 3px; }
.switch button { padding: 6px 14px; border-radius: 7px; color: var(--muted); }
.switch button[aria-pressed="true"] { background: var(--panel2); color: var(--text); }
.cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 16px 16px 0; overflow: hidden; display: flex; flex-direction: column; cursor: pointer; }
.card:hover { border-color: #3a3a41; } .card[aria-pressed="true"] { border-color: var(--c); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.panel { margin-top: 18px; background: var(--panel); border: 1px solid var(--line); border-radius: 14px; padding: 18px 20px; }
.panel h2 { margin: 0; font-size: 18px; display: flex; align-items: baseline; gap: 10px; }
.panel h2 .tier-w { margin-left: 0; }
.panel table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
.panel th { text-align: left; color: var(--muted); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--line); }
.panel td { padding: 7px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
.row { display: grid; grid-template-columns: minmax(0, 3fr) 50px 60px 150px 90px 120px 80px; gap: 10px; align-items: start; padding: 9px 8px 9px 26px; margin: 0; border-bottom: 1px solid var(--line); font-size: 13px; }
.row.head { color: var(--muted); padding-top: 14px; }
.row.runs { grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr) 70px 90px; }
.panel a { color: var(--accent); text-decoration: none; } .panel a:hover { text-decoration: underline; }
.row.red { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 120px; }
.detail { padding: 10px 26px 14px; background: var(--panel2); border-bottom: 1px solid var(--line); font-size: 13px; }
.detail p { margin: 0 0 6px; } .detail ul { margin: 0 0 8px; padding-left: 18px; }
.probs { list-style: none; padding: 0 !important; } .probs li { margin: 0 0 10px; }
.probs .t, .probs .file { display: inline; margin-right: 8px; }
.ok { color: var(--good); }
.badge.failed { color: var(--bad); border-color: var(--bad); } .badge.flaky { color: var(--accent); border-color: var(--accent); }
summary.row { cursor: pointer; list-style: none; position: relative; }
summary.row::-webkit-details-marker { display: none; }
summary.row::before { content: ""; position: absolute; left: 9px; top: 15px; border: 4px solid transparent; border-left: 6px solid var(--muted); }
details[open] > summary.row::before { transform: rotate(90deg); transform-origin: 3px 4px; }
summary.row:hover, details[open] > summary.row { background: var(--panel2); }
.why { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; padding: 12px 26px 16px; background: var(--panel2); border-bottom: 1px solid var(--line); font-size: 13px; }
.why h4 { margin: 0 0 6px; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: var(--accent); }
.why ul { margin: 0 0 8px; padding-left: 18px; } .why li { margin: 3px 0; }
.why p.muted { margin: 8px 0 4px; }
.err { margin: 0; padding: 8px 10px; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; white-space: pre-wrap; word-break: break-word; font: 12px ui-monospace, Menlo, Consolas, monospace; color: #e7b4b8; }
.panel .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.panel .t { display: block; } .panel .file, .muted { color: var(--muted); font-size: 12px; }
.panel .file { display: block; font-family: ui-monospace, Menlo, Consolas, monospace; }
.empty { color: var(--muted); margin: 12px 0 0; }
.badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; border: 1px solid var(--line); color: var(--muted); }
.badge.quarantine { color: var(--bad); border-color: var(--bad); } .badge.investigate { color: var(--accent); border-color: var(--accent); } .badge.stable { color: var(--good); border-color: #24553f; }
.card-passRate { --c: var(--good); } .card-flakeRate { --c: #f472b6; } .card-runs { --c: var(--p2); } .card-timeToGreen { --c: var(--accent); }
.card-h { margin: 0; color: #c9c9ce; display: flex; align-items: center; gap: 8px; }
.val { margin: 8px 0 2px; font: 500 30px ui-monospace, Menlo, Consolas, monospace; display: flex; align-items: baseline; gap: 8px; }
.chg { font-size: 12px; color: var(--muted); }
.chg.better { color: var(--good); } .chg.worse { color: var(--bad); }
.prev { margin: 0 0 10px; color: var(--muted); font-size: 12px; }
.spark { display: block; width: calc(100% + 32px); margin: auto -16px 0; height: 56px; }
.spark .line { fill: none; stroke: var(--c); stroke-width: 1.6; vector-effect: non-scaling-stroke; }
.spark .area { fill: var(--c); opacity: .14; }
.spark .pt { fill: var(--c); }
@media (max-width: 1000px) { .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } .app { grid-template-columns: 1fr; } .side { border-right: 0; border-bottom: 1px solid var(--line); } }
`;
