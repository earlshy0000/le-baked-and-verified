import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { buildDemoResults } from '../../scripts/demo-results.js';
import { assessProject } from '../../src/cli/assess.js';
import { auditInput } from '../../src/cli/report.js';
import { buildAuditModel } from '../../src/core/report/model.js';

const tsx = resolve('node_modules/.bin/tsx');
const entry = resolve('src/cli/index.ts');
let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bake-verify-report-demo-'));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('audit model on the demo (in-process, fixed now)', () => {
  it('summarizes, finds the gap and orders the plan', async () => {
    const now = new Date('2026-12-19T00:00:00Z');
    const repo = join(tmp, 'fixed');
    buildDemoRepo(repo, now);
    const project = await assessProject(join(repo, 'bake-verify.config.yaml'), now);
    const model = buildAuditModel(auditInput(project, now));

    expect(model.summary).toEqual([
      '4 features assessed: 1 P0, 1 P1, 1 P2, 1 P3 (2 need PR-level automation).',
      'Top risks: checkout (P0, 18.9), admin (P1, 4.2, raised from P3: Data integrity is rated 5), login (P2, 9.5).',
      'Fully tested: P0 0 of 1, P1 1 of 1, P2 1 of 1, P3 0 of 1.',
      'P0/P1 coverage gaps: checkout (some paths have no tests).',
      'First 2 weeks: automate P0 features in this order: checkout.',
    ]);
    expect(model.coverageGaps.map((g) => g.featureId)).toEqual(['checkout']); // admin (P1, gap 1) is not a gap
    expect(model.plan.map((p) => p.featureId)).toEqual(['checkout']);
    expect(model.tierTable[0]?.name).toBe('Checkout & payment');
    expect(model.dataNotes).toEqual([
      'Admin user management: code churn unknown: no source files are mapped to this feature, so churn counts as 1 (the lowest).',
    ]);
    expect(model.generatedAt).toBe('2026-12-19T00:00:00.000Z');
  });
});

describe('bake-verify report audit (subprocess, real clock)', () => {
  let config: string;
  let out: string;
  beforeAll(() => {
    const repo = join(tmp, 'live');
    buildDemoRepo(repo, new Date()); // the CLI uses the real clock
    config = join(repo, 'bake-verify.config.yaml');
    out = join(tmp, 'reports');
  });
  const cli = (args: string[]) => spawnSync(tsx, [entry, ...args], { encoding: 'utf8' });

  it('writes the Markdown audit into --out', () => {
    const res = cli(['report', 'audit', '-c', config, '--out', out]);
    expect(res.status).toBe(0);
    const files = readdirSync(out);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^audit-demo-shop-\d{4}-\d{2}-\d{2}\.md$/);
    expect(res.stdout).toBe(`wrote ${join(out, files[0] ?? '')}\n`);
    expect(res.stderr).toBe('warning: admin: churn unknown: no mapping globs\n');

    const md = readFileSync(join(out, files[0] ?? ''), 'utf8');
    // Nothing ingested: no section 5, and no placeholder (Earl, 2026-12-25).
    expect(md.split('\n').filter((l) => l.startsWith('## '))).toHaveLength(6);
    expect(md).not.toContain('Existing suite health');
    expect(md).toContain('| Checkout & payment (`checkout`) | 18.9 | P0 |');
    expect(md).toContain('1. Checkout & payment (`checkout`): score 18.9, Test coverage gap 3');
  });

  it('refuses to overwrite without --force, then overwrites with it (--json)', () => {
    const again = cli(['report', 'audit', '-c', config, '--out', out]);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('hint: Use --force to overwrite.');

    const forced = cli(['report', 'audit', '-c', config, '--out', out, '--force', '--json']);
    expect(forced.status).toBe(0);
    const json = JSON.parse(forced.stdout) as { written: string; warnings: unknown[] };
    expect(json.written).toMatch(/audit-demo-shop-\d{4}-\d{2}-\d{2}\.md$/);
    expect(json.warnings).toEqual([
      { featureId: 'admin', message: 'churn unknown: no mapping globs' },
    ]);
  });

  it('--format html writes a self-contained HTML audit next to the Markdown one', () => {
    const res = cli(['report', 'audit', '-c', config, '--out', out, '--format', 'html']);
    expect(res.status).toBe(0);
    const file = readdirSync(out).find((f) => f.endsWith('.html'));
    expect(file).toMatch(/^audit-demo-shop-\d{4}-\d{2}-\d{2}\.html$/);
    const doc = readFileSync(join(out, file ?? ''), 'utf8');
    expect(doc.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(doc).toContain('Checkout &amp; payment');
    expect(cli(['report', 'audit', '-c', config, '--out', out, '--format', 'html']).status).toBe(1);
  });

  it('rejects an unknown --format', () => {
    const res = cli(['report', 'audit', '-c', config, '--out', out, '--format', 'docx']);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("option '--format <format>'");
  });

  it('--no-ai writes the same audit as no flag (decisions A3)', () => {
    const plain = join(tmp, 'plain');
    const noAi = join(tmp, 'no-ai');
    expect(cli(['report', 'audit', '-c', config, '--out', plain]).status).toBe(0);
    expect(cli(['report', 'audit', '-c', config, '--out', noAi, '--no-ai']).status).toBe(0);
    // The header carries the real clock's minute; compare everything else, byte for byte.
    const [a, b] = [plain, noAi].map((d) =>
      readFileSync(join(d, readdirSync(d)[0] ?? ''), 'utf8').replace(/^Generated .*$/m, ''),
    );
    expect(b).toBe(a);
    expect(a).not.toContain('AI-assisted');
  });

  it('--ai prints the review checklist after the path (03 §4.4); AI off here, so all computed', () => {
    const dir = join(tmp, 'ai-off');
    const res = cli(['report', 'audit', '-c', config, '--out', dir, '--ai']);
    expect(res.status).toBe(0);
    const file = join(dir, readdirSync(dir)[0] ?? '');
    expect(res.stdout).toBe(
      [
        `wrote ${file}`,
        'Review before sending: no AI text in this report.',
        'Computed, no review needed: 3. Rationale for Checkout & payment (checkout); 3. Rationale for Admin user management (admin)',
        '',
      ].join('\n'),
    );
    const json = cli(['report', 'audit', '-c', config, '--out', dir, '--ai', '--force', '--json']);
    const parsed = JSON.parse(json.stdout) as { ai: { review: { items: unknown[] } } };
    expect(parsed.ai.review.items).toEqual([]);
  });

  it('without --ai prints only the path (no checklist)', () => {
    const dir = join(tmp, 'plain-2');
    const res = cli(['report', 'audit', '-c', config, '--out', dir]);
    expect(res.stdout).toBe(`wrote ${join(dir, readdirSync(dir)[0] ?? '')}\n`);
  });

  it('refuses --ai on the flake and monthly reports (decisions A6)', () => {
    for (const type of ['flake', 'monthly']) {
      const res = cli(['report', type, '-c', config, '--out', out, '--ai']);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain('--ai applies to report audit only');
    }
  });

  it('rejects report types that do not exist yet', () => {
    const res = cli(['report', 'weekly', '-c', config, '--out', out]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("argument 'type'");
  });
});

describe('bake-verify report audit after ingest (subprocess, real clock)', () => {
  it('has section 5 from the ingested month', () => {
    const repo = join(tmp, 'ingested');
    const now = new Date();
    buildDemoRepo(repo, now);
    const config = join(repo, 'bake-verify.config.yaml');
    const cli = (args: string[]) => spawnSync(tsx, [entry, ...args], { encoding: 'utf8' });
    expect(cli(['ingest', '-c', config, ...buildDemoResults(repo, now)]).status).toBe(0);
    const out = join(tmp, 'ingested-reports');
    expect(cli(['report', 'audit', '-c', config, '--out', out]).status).toBe(0);
    const md = readFileSync(join(out, readdirSync(out)[0] ?? ''), 'utf8');
    const s5 = md.slice(
      md.indexOf('## 5. Existing suite health'),
      md.indexOf('## 6. Recommended plan'),
    );
    expect(s5).toMatch(
      /^## 5\. Existing suite health\n\n- Pass rate \d+\.\d% over 60 runs in the last 30 days\.$/m,
    );
    expect(s5).toContain('### Flaky tests (top 10)');
    expect(s5).toContain('| quarantine |');
    expect(md).toContain('## 7. Method appendix');
  });
});
