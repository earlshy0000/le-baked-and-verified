import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { buildDemoResults } from '../../scripts/demo-results.js';

// 05 roadmap v0.2 "Done when": a month of real-shaped results produces a sensible flake ranking.
// The CLI runs in a subprocess with the real clock, so the demo is built with new Date().
const tsx = resolve('node_modules/.bin/tsx');
const entry = resolve('src/cli/index.ts');
let tmp: string;
let config: string;
let paths: string[];
// Keep CI commit and branch variables out, so the reports' own metadata is used.
const CI_VARS = new Set(['GITHUB_SHA', 'CI_COMMIT_SHA', 'GITHUB_HEAD_REF', 'GITHUB_REF_NAME']);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !CI_VARS.has(k)));
const cli = (args: string[]) => spawnSync(tsx, [entry, ...args], { encoding: 'utf8', env });

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bake-verify-flaky-'));
  const repo = join(tmp, 'demo');
  const now = new Date();
  buildDemoRepo(repo, now);
  paths = buildDemoResults(repo, now);
  config = join(repo, 'bake-verify.config.yaml');
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('bake-verify ingest + flaky on a month of demo results', () => {
  it('ingests every report, then says "already ingested" for each', () => {
    const first = cli(['ingest', '-c', config, ...paths]);
    expect(first.status).toBe(0);
    expect(first.stdout.trim().split('\n')).toHaveLength(60);
    expect(first.stdout).toMatch(/^ingested {2}.*run-00\.json: 7 tests, 8 results$/m);
    const again = cli(['ingest', '-c', config, '--json', ...paths]);
    expect(again.status).toBe(0);
    const parsed = JSON.parse(again.stdout) as { status: string }[];
    expect(parsed.map((r) => r.status)).toEqual(
      Array.from({ length: 60 }, () => 'already-ingested'),
    );
  });

  it('ranks the flaky P0 test first and quarantines the slow timeout test', () => {
    const json = cli(['flaky', '-c', config, '--json']);
    expect(json.status).toBe(0);
    const { report } = JSON.parse(json.stdout) as {
      report: {
        escalated: { titlePath: string[]; status: string }[];
        ranked: { titlePath: string[]; status: string; slowTimeout: boolean }[];
        insufficient: { titlePath: string[] }[];
      };
    };
    expect(report.escalated.map((r) => [r.titlePath.at(-1), r.status])).toEqual([
      ['pays by card', 'investigate'],
    ]);
    expect(
      report.ranked.slice(0, 2).map((r) => [r.titlePath.at(-1), r.status, r.slowTimeout]),
    ).toEqual([
      ['creates a user', 'quarantine', true],
      ['deletes a user', 'investigate', false],
    ]);
    expect(report.insufficient.map((r) => r.titlePath.at(-1))).toEqual(['clears the cart']);

    const table = cli(['flaky', '-c', config]);
    expect(table.status).toBe(0);
    expect(table.stdout.split('\n')[2]).toMatch(/^ESCALATE\s+investigate\s+P0\s+3\/60/);
  });

  it('report flake writes the month as Markdown and HTML (03 §4 "Flake report sections")', () => {
    const out = join(tmp, 'reports');
    const md = cli(['report', 'flake', '-c', config, '--out', out]);
    expect(md.status).toBe(0);
    const files = readdirSync(out);
    expect(files).toEqual([expect.stringMatching(/^flake-demo-shop-\d{4}-\d{2}-\d{2}\.md$/)]);
    const text = readFileSync(join(out, files[0] ?? ''), 'utf8');
    expect(text).toMatch(
      /## 2\. Escalations\n\n\| Status .*\n.*\n\| investigate \| P0 \| 3\/60 \|/,
    );
    expect(text).toMatch(/\| 1 \| quarantine \| P1 \| .* creates a user \[chromium\] \|/);
    expect(text).toContain('yes: a strong flake predictor');

    const html = cli([
      'report',
      'flake',
      '-c',
      config,
      '--out',
      out,
      '--format',
      'html',
      '--since',
      '7d',
    ]);
    expect(html.status).toBe(0);
    const doc = readFileSync(
      join(out, readdirSync(out).find((f) => f.endsWith('.html')) ?? ''),
      'utf8',
    );
    expect(doc).toContain('Window: last 7 days.');
  });

  it('report monthly writes this month to date (03 §4.2)', () => {
    const now = new Date();
    const ym = `${String(now.getFullYear())}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const out = join(tmp, 'monthly');
    const res = cli(['report', 'monthly', '-c', config, '--out', out, '--month', ym]);
    expect(res.status).toBe(0);
    expect(readdirSync(out)).toEqual([`monthly-demo-shop-${ym}.md`]);
    const text = readFileSync(join(out, `monthly-demo-shop-${ym}.md`), 'utf8');
    expect(text.split('\n')[0]).toBe(`# Monthly report: demo-shop, ${ym} (to date)`);
    expect(text).toMatch(/\| Pass rate \| \d+\.\d% \|/);
    expect(text).toContain("## 5. Next month's focus");
    expect(text).toContain('No spec files were added.'); // the demo specs are 120 days old
  });

  it('report rejects --month and --since on the wrong report type', () => {
    const month = cli(['report', 'audit', '-c', config, '--month', '2026-11']);
    expect(month.status).toBe(1);
    expect(month.stderr).toContain('--month applies to report monthly only');
    const since = cli(['report', 'monthly', '-c', config, '--since', '7d']);
    expect(since.status).toBe(1);
    expect(since.stderr).toContain('--since applies to report flake only');
  });

  it('report flake with nothing ingested exits 1 with the ingest hint', () => {
    const empty = join(tmp, 'empty');
    buildDemoRepo(empty, new Date());
    const res = cli([
      'report',
      'flake',
      '-c',
      join(empty, 'bake-verify.config.yaml'),
      '--out',
      join(tmp, 'r2'),
    ]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('No test results in the database');
    expect(res.stderr).toContain('hint: Run bake-verify ingest');
  });

  it('report monthly with nothing ingested exits 1 with the ingest hint', () => {
    const empty = join(tmp, 'empty-monthly');
    buildDemoRepo(empty, new Date());
    const res = cli([
      'report',
      'monthly',
      '-c',
      join(empty, 'bake-verify.config.yaml'),
      '--out',
      join(tmp, 'r3'),
    ]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('hint: Run bake-verify ingest');
  });
});
