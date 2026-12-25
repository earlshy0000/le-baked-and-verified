import { spawnSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { assessProject } from '../../src/cli/assess.js';

const tsx = resolve('node_modules/.bin/tsx');
const entry = resolve('src/cli/index.ts');
let tmp: string;
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bake-verify-demo-'));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('assessProject on the demo (in-process, fixed now)', () => {
  it('scores all four features', async () => {
    const now = new Date('2026-12-19T00:00:00Z');
    const repo = join(tmp, 'fixed');
    buildDemoRepo(repo, now);
    const { assessments, warnings } = await assessProject(
      join(repo, 'bake-verify.config.yaml'),
      now,
    );

    const summary = assessments.map((a) => ({
      id: a.featureId,
      churnLines: a.inputs.churnLines,
      signals: a.inputs.signals,
      tier: a.tier,
    }));
    expect(summary).toEqual([
      {
        id: 'checkout',
        churnLines: 120,
        signals: { churn: 5, defectHistory: 4, complexity: 4, coverageGap: 3 },
        tier: 'P0',
      },
      {
        id: 'admin',
        churnLines: null,
        signals: { churn: 1, defectHistory: 3, complexity: 3, coverageGap: 1 },
        tier: 'P1',
      },
      {
        id: 'login',
        churnLines: 40,
        signals: { churn: 3, defectHistory: 2, complexity: 3, coverageGap: 1 },
        tier: 'P2',
      },
      {
        id: 'search',
        churnLines: 0,
        signals: { churn: 1, defectHistory: 1, complexity: 2, coverageGap: 5 },
        tier: 'P3',
      },
    ]);
    // 4.5 × 4.2, 2.1 × 2.0 (lifted by dataIntegrity 5), 3.95 × 2.4, 2.25 × 1.8
    expect(assessments.map((a) => a.score)).toEqual([
      expect.closeTo(18.9, 10),
      expect.closeTo(4.2, 10),
      expect.closeTo(9.48, 10),
      expect.closeTo(4.05, 10),
    ]);
    expect(assessments[1]?.inputs.overrides).toEqual([
      { rule: 'floorP1IfImpact', dimensions: ['dataIntegrity'], from: 'P3', to: 'P1' },
    ]);
    expect(warnings).toEqual([{ featureId: 'admin', message: 'churn unknown: no mapping globs' }]);
  });
});

describe('bake-verify assess (subprocess, real clock)', () => {
  let config: string;
  beforeAll(() => {
    const repo = join(tmp, 'live');
    buildDemoRepo(repo, new Date()); // the CLI uses the real clock
    config = join(repo, 'bake-verify.config.yaml');
  });
  const cli = (args: string[]) => spawnSync(tsx, [entry, ...args], { encoding: 'utf8' });

  it('prints the table on stdout and warnings on stderr', () => {
    const res = cli(['assess', '--config', config]);
    expect(res.status).toBe(0);
    const lines = res.stdout.trimEnd().split('\n');
    expect(lines[0]).toMatch(/^Feature\s+Impact\s+Likelihood\s+Score\s+Tier\s+Cadence\s+Override$/);
    expect(lines.slice(2).map((l) => l.split(/\s+/)[0])).toEqual([
      'checkout',
      'admin',
      'login',
      'search',
    ]);
    expect(lines[2]).toMatch(/^checkout\s+4\.50\s+4\.20\s+18\.9\s+P0\s/);
    expect(lines[3]).toMatch(/P3 -> P1 \(dataIntegrity\)$/);
    expect(lines[5]).toMatch(/^search\s+2\.25\s+1\.80\s+4\.1\s+P3\s/);
    expect(res.stderr).toBe('warning: admin: churn unknown: no mapping globs\n');
  });

  it('--json has full precision and warnings as objects', () => {
    const res = cli(['assess', '--config', config, '--json']);
    expect(res.status).toBe(0);
    const out = JSON.parse(res.stdout) as {
      assessments: { featureId: string; score: number }[];
      warnings: unknown[];
    };
    expect(out.assessments.map((a) => a.featureId)).toEqual([
      'checkout',
      'admin',
      'login',
      'search',
    ]);
    expect(out.assessments[2]?.score).toBeCloseTo(9.48, 10);
    expect(out.warnings).toEqual([
      { featureId: 'admin', message: 'churn unknown: no mapping globs' },
    ]);
    expect(res.stderr).toBe('warning: admin: churn unknown: no mapping globs\n');
  });

  it('--suggest needs --ai', () => {
    const res = cli(['assess', '--config', config, '--suggest']);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('--suggest needs --ai');
  });

  it('--ai --suggest with AI off prints the table and no suggestions (llm.enabled: false)', () => {
    const res = cli(['assess', '--config', config, '--ai', '--suggest']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Suggested impact ratings (AI-suggested for review');
    expect(res.stdout.match(/no suggestion \(no valid AI answer\)/g)).toHaveLength(4);
    expect(res.stderr).toContain('AI unavailable (AI off (llm.enabled is false))');
  });

  it('exits 1 with a hint when the config is missing', () => {
    const res = cli(['assess', '--config', join(tmp, 'nope.yaml')]);
    expect(res.status).toBe(1);
    expect(res.stderr).toContain('hint: Run `bake-verify init` to create it.');
  });
});

describe('bake-verify assess in a project set up before the rename', () => {
  it('finds suite-health.config.yaml without --config and warns once', () => {
    const repo = join(tmp, 'legacy');
    buildDemoRepo(repo, new Date('2026-12-19T00:00:00Z'));
    renameSync(join(repo, 'bake-verify.config.yaml'), join(repo, 'suite-health.config.yaml'));
    const res = spawnSync(tsx, [entry, 'assess'], { cwd: repo, encoding: 'utf8' });
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/^Feature\s+Impact/);
    const renamed = res.stderr.split('\n').filter((l) => l.includes('renamed to bake-verify'));
    expect(renamed).toEqual([
      'warning: suite-health was renamed to bake-verify; rename suite-health.config.yaml to bake-verify.config.yaml',
    ]);
  });
});
