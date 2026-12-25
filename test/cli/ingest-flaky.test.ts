import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { buildDemoResults } from '../../scripts/demo-results.js';
import { flakyProject, parseSince, renderFlakyReport } from '../../src/cli/flaky.js';
import { ingestPaths } from '../../src/cli/ingest.js';
import { BakeVerifyError } from '../../src/errors.js';

const NOW = new Date('2026-12-21T12:00:00Z');
let tmp: string;
let config: string;
let paths: string[];

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'ingest-flaky-'));
  const repo = join(tmp, 'repo');
  buildDemoRepo(repo, NOW);
  paths = buildDemoResults(repo, NOW);
  config = join(repo, 'bake-verify.config.yaml');
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const label = (r: { file: string; titlePath: string[] }) =>
  `${r.file} › ${r.titlePath.join(' › ')}`;

describe('ingest + flaky on a month of demo results', () => {
  it('ingests 60 reports (55 Playwright JSON, 5 allure-results)', async () => {
    const results = await ingestPaths(config, paths, { env: {} });
    expect(results).toHaveLength(60);
    expect(results.every((r) => r.status === 'ingested' && r.warnings.length === 0)).toBe(true);
    expect(results.filter((r) => r.format === 'allure')).toHaveLength(5);
  });

  it('reports "already ingested" for every report the second time', async () => {
    const results = await ingestPaths(config, paths, { env: {} });
    expect(results.map((r) => r.status)).toEqual(
      Array.from({ length: 60 }, () => 'already-ingested'),
    );
  });

  it('ranks the planted flakes as expected, with the P0 test escalated first', async () => {
    const { report, warnings } = await flakyProject(config, {}, NOW);
    expect(warnings).toEqual([]);
    if (!report) throw new Error('no report');
    expect(
      report.escalated.map((r) => [label(r), r.tier, r.status, r.flakyRuns, r.runs, r.category]),
    ).toEqual([
      [
        'tests/checkout/payment.spec.ts › checkout › pays by card',
        'P0',
        'investigate',
        3,
        60,
        'locator',
      ],
    ]);
    expect(
      report.ranked.slice(0, 2).map((r) => [label(r), r.status, r.flakyRuns, r.runs, r.category]),
    ).toEqual([
      ['tests/admin/users.spec.ts › admin › creates a user', 'quarantine', 9, 60, 'timeout'],
      ['tests/admin/users.spec.ts › admin › deletes a user', 'investigate', 5, 60, 'network'],
    ]);
    // The stable ones tie on everything but the test id hash, so only the set is fixed.
    expect(
      report.ranked
        .slice(2)
        .map((r) => [label(r), r.status, r.runs])
        .sort(),
    ).toEqual([
      ['tests/auth/login.spec.ts › login › remembers the session', 'stable', 60],
      ['tests/auth/login.spec.ts › login › signs in', 'stable', 60],
      ['tests/auth/logout.spec.ts › logout › signs out', 'stable', 60],
      ['tests/checkout/payment.spec.ts › checkout › applies a voucher', 'stable', 60],
    ]);
    const deletes = report.ranked.find((r) => r.titlePath.at(-1) === 'deletes a user');
    expect(deletes).toMatchObject({ commitFlakes: 5, retryFlakes: 0, tier: 'P1', escalate: false });
    const creates = report.ranked.find((r) => r.titlePath.at(-1) === 'creates a user');
    expect(creates).toMatchObject({ slow: true, slowTimeout: true, retryFlakes: 9 });
    expect(report.insufficient.map(label)).toEqual([
      'tests/auth/logout.spec.ts › logout › clears the cart',
    ]);
  });

  it('honours --since', async () => {
    const { report } = await flakyProject(config, { since: '7d' }, NOW);
    expect(report?.escalated.map((r) => [r.titlePath.at(-1), r.flakyRuns, r.runs])).toEqual([
      ['pays by card', 1, 14],
    ]);
  });

  it('renders escalated tests first, then the non-stable ranked ones', async () => {
    const { report } = await flakyProject(config, {}, NOW);
    if (!report) throw new Error('no report');
    const text = renderFlakyReport(report, 5);
    const lines = text.split('\n');
    expect(lines[0]).toMatch(
      /^Rank\s+Status\s+Tier\s+Flaky\s+Rate\s+Wilson\s+Category\s+p95\s+Test$/,
    );
    expect(lines[2]).toMatch(
      /^ESCALATE\s+investigate\s+P0\s+3\/60\s+5\.0%\s+0\.017\s+locator\s+3\.0s\s+tests\/checkout\/payment\.spec\.ts › checkout › pays by card \[chromium\]$/,
    );
    expect(lines[3]).toMatch(
      /^1\s+quarantine\s+P1\s+9\/60\s+15\.0%\s+0\.081\s+timeout\s+30\.0s slow\s+tests\/admin\/users\.spec\.ts › admin › creates a user \[chromium\]$/,
    );
    expect(lines[4]).toMatch(/^2\s+investigate\s+P1\s+5\/60\s+8\.3%/);
    expect(text).toContain('4 stable tests not shown (--json lists every test).');
    expect(text).toContain('Insufficient data (fewer than 5 runs): 1 test');
    expect(text).toContain(
      '  tests/auth/logout.spec.ts › logout › clears the cart [chromium]: 4 runs',
    );
    expect(text).toContain('Fix hints:');
    expect(text).toMatch(/ {2}network: Check the backend/);
  });
});

describe('ingest refusals', () => {
  it('refuses a folder with a repeated Retry=N unless --force', async () => {
    const folder = join(tmp, 'repeat');
    mkdirSync(folder);
    cpSync(new URL('../fixtures/allure/handmade-repeat-each/', import.meta.url), folder, {
      recursive: true,
    });
    await expect(ingestPaths(config, [folder], { env: {} })).rejects.toThrow(
      new BakeVerifyError(
        `${folder}: 1 test has the same retry number twice; the folder may contain several runs or --repeat-each`,
        'Clean allure-results before each run, or pass --force to ingest it anyway.',
      ),
    );
    const [forced] = await ingestPaths(config, [folder], { env: {}, force: true });
    expect(forced).toMatchObject({ status: 'ingested', format: 'allure' });
    expect(forced?.warnings).toHaveLength(1);
  });

  it('stops at a missing path, keeping the reports before it', async () => {
    const seen: string[] = [];
    await expect(
      ingestPaths(config, [paths[0] ?? '', join(tmp, 'nope.json')], { env: {} }, (r) =>
        seen.push(r.status),
      ),
    ).rejects.toThrow(/not found/);
    expect(seen).toEqual(['already-ingested']);
  });
});

describe('flaky edge cases', () => {
  it('parses --since as whole days', () => {
    expect(parseSince('7d')).toBe(7);
    expect(() => parseSince('2w')).toThrow(BakeVerifyError);
    expect(() => parseSince('0d')).toThrow(BakeVerifyError);
  });

  it('gives no report for an empty database', async () => {
    const repo = join(tmp, 'empty');
    buildDemoRepo(repo, NOW);
    expect(await flakyProject(join(repo, 'bake-verify.config.yaml'), {}, NOW)).toEqual({
      windowDays: 30,
      flaky: { windowDays: 30, minRuns: 5, investigateRate: 0.02, quarantineRate: 0.1 },
      projectName: 'demo-shop',
      report: null,
      warnings: [],
      aiStatus: null,
      ai: null,
    });
  });

  it('still ranks without tiers when assess fails, with a warning', async () => {
    const repo = join(tmp, 'no-tests');
    buildDemoRepo(repo, NOW);
    await ingestPaths(join(repo, 'bake-verify.config.yaml'), paths.slice(0, 6), { env: {} });
    rmSync(join(repo, 'tests'), { recursive: true });
    const { report, warnings } = await flakyProject(join(repo, 'bake-verify.config.yaml'), {}, NOW);
    expect(warnings).toEqual([
      {
        message: expect.stringMatching(
          /^P0 escalation is off: could not assess features: testDir not found/,
        ) as string,
      },
    ]);
    expect(report?.escalated).toEqual([]);
    expect(report?.insufficient.every((r) => r.tier === null)).toBe(true);
  });
});
