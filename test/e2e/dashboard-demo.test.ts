import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { buildDemoResults } from '../../scripts/demo-results.js';

const tsx = resolve('node_modules/.bin/tsx');
const entry = resolve('src/cli/index.ts');
const cli = (args: string[]) => spawnSync(tsx, [entry, ...args], { encoding: 'utf8' });
let tmp: string;
let config: string;
let empty: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bake-verify-dashboard-'));
  const repo = join(tmp, 'demo');
  const now = new Date(); // the CLI uses the real clock
  buildDemoRepo(repo, now);
  config = join(repo, 'bake-verify.config.yaml');
  const results = buildDemoResults(repo, now);
  expect(cli(['ingest', '-c', config, ...results]).status).toBe(0);
  const fresh = join(tmp, 'fresh');
  buildDemoRepo(fresh, new Date());
  empty = join(fresh, 'bake-verify.config.yaml');
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('bake-verify dashboard', () => {
  it('writes one offline page with the cards and the features with tiers', () => {
    const out = join(tmp, 'out', 'dashboard.html');
    const res = cli(['dashboard', '-c', config, '--out', out]);
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe(`wrote ${out}`);
    const page = readFileSync(out, 'utf8');
    expect(page).toContain('<h1>demo-shop</h1>');
    expect(page).toMatch(
      /<span class="dot tier-p0"><\/span>Checkout &amp; payment<span class="tier-w">P0<\/span>/,
    );
    for (const label of ['Pass rate', 'Flake rate', 'Runs', 'Mean time to green']) {
      expect(page).toContain(`<span class="dot"></span>${label}</p>`);
    }
    expect(page).toMatch(/runs since \d{4}-\d{2}-\d{2}/);
  });

  it('overwrites the page on the next run (a view, not a deliverable)', () => {
    const out = join(tmp, 'again.html');
    expect(cli(['dashboard', '-c', config, '--out', out]).status).toBe(0);
    expect(cli(['dashboard', '-c', config, '--out', out]).status).toBe(0);
  });

  it('takes several projects; --json gives the path and warnings', () => {
    const out = join(tmp, 'two.html');
    const res = cli(['dashboard', '-c', config, '-c', empty, '--out', out, '--json']);
    expect(res.status).toBe(0);
    const json = JSON.parse(res.stdout) as { written: string; warnings: string[] };
    expect(json.written).toBe(out);
    expect(json.warnings).toContain('demo-shop: admin: churn unknown: no mapping globs');
    const page = readFileSync(out, 'utf8');
    expect(page.match(/<section class="project"/g)).toHaveLength(2);
    expect(page).toContain('No runs yet: run bake-verify ingest &lt;report&gt; first.');
  });
});
