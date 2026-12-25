import { describe, expect, it } from 'vitest';
import { renderDashboardHtml, sparkline } from '../../src/adapters/dashboard-html.js';
import { buildDashboardProject } from '../../src/core/dashboard/model.js';
import { base, data, flaky, type Plan } from '../core/report/monthly-fixtures.js';

const RUNS: [string, string, Plan, string | null][] = [
  ['A', '2026-12-04T10:00:00.000Z', base(), 'main'],
  ['B', '2026-12-10T10:00:00.000Z', base({ pay: flaky }), 'main'],
];
const project = (name: string) =>
  buildDashboardProject({
    projectName: name,
    generatedAt: '2026-12-15T00:00:00.000Z',
    config: { minRuns: 1, investigateRate: 0.05, quarantineRate: 0.15 },
    data: data(RUNS),
    features: [
      { id: 'checkout', name: 'Checkout <pay>', tier: 'P0', testIds: ['pay'] },
      { id: 'search', name: 'Search', tier: null, testIds: [] },
    ],
  });

describe('sparkline', () => {
  it('draws a line through the points, breaking at gaps, scaled from 0 to the max', () => {
    expect(sparkline([0, 2, 4]).value).toContain('d="M0 30L50 16L100 2"');
    const gap = sparkline([1, null, 1, 1]).value;
    expect(gap).toContain('<circle'); // a lone point between gaps
    expect(gap).toContain('M66.7 2L100 2');
  });

  it('is empty without points', () => {
    expect(sparkline([]).value).not.toContain('<path');
    expect(sparkline([null, null]).value).not.toContain('<path');
  });
});

describe('renderDashboardHtml', () => {
  const page = renderDashboardHtml({
    generatedAt: '2026-12-15T00:00:00.000Z',
    projects: [project('demo-shop'), project('second')],
  });

  it('is one self-contained page: nothing loaded from outside', () => {
    expect(page.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(page).not.toMatch(/\b(src|href)="https?:/);
    expect(page).not.toMatch(/@import|url\(http/);
    expect(page).toContain('<script>');
  });

  it('has the sidebar: projects, then features with tier dots and the tier in words', () => {
    expect(page).toContain('<span>Baked &amp; Verified</span>');
    expect(page).toContain('<title>Baked &amp; Verified dashboard</title>');
    expect(page).toMatch(
      /data-project-btn="0"[^>]*>\s*<span>demo-shop<\/span>\s*<span class="n">2<\/span>/,
    );
    expect(page).toContain(
      '<span class="dot tier-p0"></span>Checkout &lt;pay&gt;<span class="tier-w">P0</span>',
    );
    expect(page).toContain(
      '<span class="dot tier-none"></span>Search<span class="tier-w">no tier</span>',
    );
  });

  it('renders every period of every project; 30d and the first project show first', () => {
    for (const k of ['7d', '30d', '90d', 'all']) expect(page).toContain(`data-period-btn="${k}"`);
    expect(page.match(/class="cards"/g)).toHaveLength(8);
    expect(page.match(/<div class="cards" data-period="30d">/g)).toHaveLength(2);
    expect(page.match(/<div class="cards" data-period="7d" hidden>/g)).toHaveLength(2);
    expect(page).toContain('<section class="project" data-project="1" hidden>');
  });

  it('shows each card with its value, change, previous period and sparkline', () => {
    expect(page).toContain('<p class="card-h"><span class="dot"></span>Pass rate</p>');
    expect(page).toMatch(
      /<p class="val">1<span class="chg">0<\/span><\/p>\s*<p class="prev">vs previous 7 days: 1<\/p>/,
    );
    expect(page).toContain('<span class="chg worse">');
    expect(page.match(/<svg class="spark"/g)).toHaveLength(32);
  });

  // Earl, 2026-12-25: a feature in the sidebar opens its tests; a card opens its details.
  const panel = (view: string) => {
    const start = page.indexOf(`<div class="panel" data-view="${view}" hidden>`);
    return page.slice(start, page.indexOf('<div class="panel"', start + 1));
  };

  it('makes features and cards clickable, each with a panel per period under the cards', () => {
    expect(page).toContain(
      '<button type="button" class="feat" data-view-btn="f:checkout" data-in="0" aria-pressed="false">',
    );
    expect(page).toContain(
      '<div class="card card-passRate" role="button" tabindex="0" data-view-btn="c:passRate" aria-pressed="false">',
    );
    for (const v of [
      'f:checkout',
      'f:search',
      'c:passRate',
      'c:flakeRate',
      'c:runs',
      'c:timeToGreen',
    ]) {
      expect(
        page.match(new RegExp(`<div class="panel" data-view="${v}" hidden>`, 'g')),
      ).toHaveLength(8);
    }
    expect(page).toContain('<div class="details" data-period="7d" hidden>');
  });

  it('a feature panel lists only its tests, with pass rate, flake rate and status in words', () => {
    // 7d holds run B only: pay retried and passed.
    const p = panel('f:checkout');
    expect(p).toContain('<h2>Checkout &lt;pay&gt; <span class="tier-w">P0</span></h2>');
    expect(p).toContain('<span class="t">pay</span><span class="file">tests/pay.spec.ts</span>');
    expect(p).toContain('100.0% <span class="muted">1 of 1</span>');
    expect(p).toMatch(/<span class="badge (stable|investigate|quarantine)">/);
    expect(p).not.toContain('>login<');
    expect(panel('f:search')).toContain('No tests of this feature ran in this period.');
  });

  it('each test opens like an accordion: why it has its status and what to do', () => {
    const p = panel('f:checkout');
    expect(p).toContain('<details class="test"><summary class="row">');
    expect(p).toContain(
      '<h4>Why</h4><ul><li>Flaky in 1 of 1 run (100.0%): 1 failed, then passed on a retry.</li>',
    );
    expect(p).toContain('<h4>What to do</h4><ul><li>');
    expect(p).toMatch(
      /Flaky runs to reproduce:<\/p><ul class="flakes"><li>2026-12-10 \d\d:\d\d \(UTC[^)]*\) on <code>sha-B<\/code><\/li>/,
    );
  });

  it('the cards open the tests by pass rate, the flaky tests, the runs and the red stretches', () => {
    expect(panel('c:passRate')).toContain('<span class="t">login</span>');
    expect(panel('c:flakeRate')).toContain('<span class="t">pay</span>');
    expect(panel('c:flakeRate')).not.toContain('<span class="t">login</span>');
    expect(panel('c:runs')).toMatch(
      /<summary class="row runs"><span>[^<]+<\/span><span>main<\/span><span><code>sha-B<\/code><\/span><span><span class="muted">-<\/span><\/span><span class="num">5 of 5<\/span><\/summary>/,
    );
    expect(panel('c:timeToGreen')).toContain('Main was not red in this period.');
  });

  it('each run opens: its failed and flaky tests, or all passed (Earl, 2026-12-25)', () => {
    const runs = page.slice(page.indexOf('<div class="panel" data-view="c:runs"'));
    // 30d: run B (pay flaky on retry) then run A (all passed).
    expect(runs).toContain(
      '<li><span class="badge flaky">flaky</span> <span class="t">pay</span><span class="file">tests/pay.spec.ts</span><span class="muted">2 attempts</span></li>',
    );
    expect(runs).toContain('<p class="ok">All 5 passed.</p>');
  });

  it('links the run to CI and the commit when known', () => {
    const d = data(RUNS);
    for (const r of d.runs) r.ciUrl = `https://github.com/acme/shop/actions/runs/${r.id}`;
    const linked = renderDashboardHtml({
      generatedAt: '2026-12-15T00:00:00.000Z',
      projects: [
        buildDashboardProject({
          projectName: 'x',
          generatedAt: '2026-12-15T00:00:00.000Z',
          config: { minRuns: 1, investigateRate: 0.05, quarantineRate: 0.15 },
          data: d,
          features: [],
        }),
      ],
    });
    expect(linked).toContain(
      '<a href="https://github.com/acme/shop/commit/sha-B" target="_blank" rel="noopener"><code>sha-B</code></a>',
    );
    expect(linked).toContain(
      '<a href="https://github.com/acme/shop/actions/runs/B" target="_blank" rel="noopener">CI run</a>',
    );
    expect(page).toContain('<span class="muted">-</span>'); // no CI link stored
  });

  it('has no emoji', () => {
    expect(page).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
