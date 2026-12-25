import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parsePlaywrightJson } from '../../src/adapters/playwright-json.js';
import { BakeVerifyError } from '../../src/errors.js';

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/playwright/${name}`, import.meta.url), 'utf8');
const basicText = fixture('basic.json');
const basic = parsePlaywrightJson(basicText, { testDir: './tests', env: {} });

const sha16 = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const caseNamed = (title: string, project = 'desktop') => {
  const c = basic.cases.find((x) => x.titlePath.at(-1) === title && x.project === project);
  if (!c) throw new Error(`no case ${title} [${project}]`);
  return c;
};
const resultsOf = (testId: string) => basic.results.filter((r) => r.testId === testId);
const outcomeOf = (testId: string) => basic.outcomes.find((o) => o.testId === testId)?.outcome;

describe('parsePlaywrightJson on basic.json (Playwright 1.66.1)', () => {
  it('has one case per spec and project', () => {
    expect(basic.cases).toHaveLength(16);
    expect(new Set(basic.cases.map((c) => c.project))).toEqual(new Set(['desktop', 'mobile']));
    expect(new Set(basic.cases.map((c) => c.id)).size).toBe(16);
  });

  it('makes file paths repo-relative with POSIX separators', () => {
    expect(new Set(basic.cases.map((c) => c.file))).toEqual(
      new Set(['tests/checkout/pay.spec.ts', 'tests/search.spec.ts']),
    );
  });

  it('builds titlePath from describes and the spec title, without file or project', () => {
    expect(caseNamed('pays with a valid card').titlePath).toEqual([
      'checkout',
      'card',
      'pays with a valid card',
    ]);
    expect(caseNamed('finds a product').titlePath).toEqual(['finds a product']);
  });

  it('hashes the repo-relative file, titlePath and project into the test id', () => {
    expect(caseNamed('pays with a valid card').id).toBe(
      sha16(
        'tests/checkout/pay.spec.ts\u0000checkout > card > pays with a valid card\u0000desktop',
      ),
    );
  });

  it('keeps tags, annotations and expectedStatus', () => {
    const card = caseNamed('pays with a valid card', 'mobile');
    expect(card.tags).toEqual(['smoke']);
    expect(card.annotations).toEqual([{ type: 'issue', description: 'DEMO-1' }]);
    expect(caseNamed('sorts by rating').annotations).toEqual([{ type: 'fixme' }]);
    expect(caseNamed('rejects an empty query').expectedStatus).toBe('failed');
  });

  it('stores one result per attempt, numbered by retry, with raw statuses', () => {
    expect(resultsOf(caseNamed('rejects an expired card').id).map((r) => r.attempt)).toEqual([
      0, 1, 2,
    ]);
    expect(resultsOf(caseNamed('confirms within the timeout').id).map((r) => r.status)).toEqual([
      'timedOut',
      'timedOut',
      'timedOut',
    ]);
    expect(resultsOf(caseNamed('filters by price').id)).toMatchObject([
      { attempt: 0, status: 'skipped', durationMs: 0, errorMessage: null, errorStack: null },
    ]);
    expect(basic.results.every((r) => r.runId === basic.run.id)).toBe(true);
  });

  it('separates flaky from passed and failed', () => {
    expect(outcomeOf(caseNamed('applies a voucher on retry').id)).toBe('flaky');
    expect(outcomeOf(caseNamed('rejects an expired card').id)).toBe('failed');
    expect(outcomeOf(caseNamed('finds a product').id)).toBe('passed');
    expect(outcomeOf(caseNamed('rejects an empty query').id)).toBe('passed');
    expect(outcomeOf(caseNamed('sorts by rating').id)).toBe('skipped');
  });

  it("agrees with Playwright's own per-test status for every test", () => {
    const map = { expected: 'passed', unexpected: 'failed', flaky: 'flaky', skipped: 'skipped' };
    expect(basic.outcomes).toHaveLength(16);
    for (const o of basic.outcomes)
      expect(o.outcome).toBe(o.playwrightStatus && map[o.playwrightStatus]);
  });

  it('strips ANSI colour codes from error message and stack', () => {
    const [first] = resultsOf(caseNamed('applies a voucher on retry').id);
    expect(first?.errorMessage).toContain('expect(received).toBeGreaterThan(expected)');
    expect(first?.errorStack).toContain('at /work/demo/tests/checkout/pay.spec.ts:15:28');
    expect(
      basic.results.some((r) => `${r.errorMessage ?? ''}${r.errorStack ?? ''}`.includes('\u001b[')),
    ).toBe(false);
  });

  it('reads the run start and the git commit from the report', () => {
    expect(basic.run).toMatchObject({
      source: 'playwright-json',
      commitSha: '62ea47447b312c6bd5fe44c84a54617f79fa7321',
      branch: 'main',
      startedAt: '2026-12-21T07:58:42.957Z',
      ciUrl: null,
    });
    expect(basic.warnings).toEqual([]);
  });
});

describe('run and test ids', () => {
  it('uses the first 16 hex of sha256(file contents) as the run id', () => {
    expect(basic.run.id).toBe(sha16(basicText));
  });

  it('is idempotent, and one more byte changes only the run id', () => {
    const again = parsePlaywrightJson(basicText, { testDir: './tests', env: {} });
    expect(again).toEqual(basic);
    const changed = parsePlaywrightJson(`${basicText}\n`, { testDir: './tests', env: {} });
    expect(changed.run.id).not.toBe(basic.run.id);
    expect(changed.cases).toEqual(basic.cases);
  });
});

describe('file paths', () => {
  const files = (testDir: string | undefined, rootDir = '/work/demo/tests') => {
    const report = JSON.parse(basicText) as { config: { rootDir: string } };
    report.config.rootDir = rootDir;
    return parsePlaywrightJson(JSON.stringify(report), { ...(testDir && { testDir }), env: {} });
  };

  it.each([
    { label: './tests', testDir: './tests', expected: 'tests/search.spec.ts' },
    { label: 'tests/', testDir: 'tests/', expected: 'tests/search.spec.ts' },
    { label: 'Windows separators', testDir: '.\\tests', expected: 'tests/search.spec.ts' },
  ])('testDir $label → $expected', ({ testDir, expected }) => {
    expect(files(testDir).cases.map((c) => c.file)).toContain(expected);
  });

  it('keeps paths as written when testDir is omitted (rootDir is the repo root)', () => {
    const parsed = files(undefined);
    expect(parsed.cases.map((c) => c.file)).toContain('search.spec.ts');
    expect(parsed.warnings).toEqual([]);
  });

  it('accepts a Windows rootDir that ends with testDir', () => {
    expect(files('tests', 'C:\\work\\demo\\tests').warnings).toEqual([]);
  });

  it('warns when rootDir does not end with testDir', () => {
    expect(files('tests', '/work/demo/e2e').warnings).toEqual([
      'report rootDir /work/demo/e2e does not end with testDir "tests"; test file paths may not be repo-relative',
    ]);
  });

  it('rejects a testDir outside the repo', () => {
    expect(() => files('../tests')).toThrow(
      new BakeVerifyError(
        'testDir "../tests" is outside the repo',
        'Set project.testDir relative to project.repoPath.',
      ),
    );
  });
});

describe('commit, branch and CI url', () => {
  const run = (opts: Parameters<typeof parsePlaywrightJson>[1]) =>
    parsePlaywrightJson(basicText, { testDir: 'tests', ...opts }).run;
  const meta = '62ea47447b312c6bd5fe44c84a54617f79fa7321';

  it.each([
    {
      label: '--commit wins',
      commit: 'c1',
      env: { GITHUB_SHA: 'g1', CI_COMMIT_SHA: 'l1' },
      sha: 'c1',
    },
    { label: 'GITHUB_SHA next', env: { GITHUB_SHA: 'g1', CI_COMMIT_SHA: 'l1' }, sha: 'g1' },
    { label: 'CI_COMMIT_SHA next', env: { GITHUB_SHA: '', CI_COMMIT_SHA: 'l1' }, sha: 'l1' },
    { label: 'report metadata next', env: {}, sha: meta },
  ])('$label', ({ commit, env, sha }) => {
    expect(run({ ...(commit && { commit }), env }).commitSha).toBe(sha);
  });

  it('falls back to unknown, with null branch, start and CI url', () => {
    expect(
      parsePlaywrightJson(fixture('handmade-interrupted.json'), { testDir: 'tests', env: {} }).run,
    ).toMatchObject({ commitSha: 'unknown', branch: null, startedAt: null, ciUrl: null });
  });

  it('reads branch and CI url from GitHub env', () => {
    expect(
      run({
        env: {
          GITHUB_REF_NAME: 'feat/x',
          GITHUB_SERVER_URL: 'https://github.com',
          GITHUB_REPOSITORY: 'demo/shop',
          GITHUB_RUN_ID: '42',
        },
      }),
    ).toMatchObject({ branch: 'feat/x', ciUrl: 'https://github.com/demo/shop/actions/runs/42' });
  });

  it('takes the PR branch from GITHUB_HEAD_REF, not the 13/merge ref name', () => {
    expect(run({ env: { GITHUB_HEAD_REF: 'feat/x', GITHUB_REF_NAME: '13/merge' } }).branch).toBe(
      'feat/x',
    );
  });

  it('keeps GITHUB_SHA (the merge commit on PR runs) as the commit', () => {
    expect(run({ env: { GITHUB_SHA: 'merge1', GITHUB_HEAD_REF: 'feat/x' } }).commitSha).toBe(
      'merge1',
    );
  });

  it('reads branch and CI url from GitLab env', () => {
    expect(
      run({ env: { CI_COMMIT_REF_NAME: 'main', CI_JOB_URL: 'https://gitlab.example/j/7' } }),
    ).toMatchObject({ branch: 'main', ciUrl: 'https://gitlab.example/j/7' });
  });
});

describe('hand-made fixtures', () => {
  it('handles interrupted attempts the way Playwright 1.66.1 does', () => {
    const parsed = parsePlaywrightJson(fixture('handmade-interrupted.json'), {
      testDir: 'tests',
      env: {},
    });
    expect(
      parsed.cases.map((c) => [
        c.titlePath.at(-1),
        parsed.outcomes.find((o) => o.testId === c.id)?.outcome,
      ]),
    ).toEqual([
      ['fails, then the run is interrupted', 'failed'],
      ['interrupted on its only attempt', 'skipped'],
      ['did not run after the interrupt', 'skipped'],
    ]);
    expect(parsed.results.map((r) => r.status)).toEqual([
      'failed',
      'interrupted',
      'interrupted',
      'skipped',
    ]);
    expect(parsed.results[0]).toMatchObject({ errorMessage: 'Error: boom', durationMs: 12 });
  });

  it.each(['handmade-repeat-each.json', 'handmade-repeat-each-not-run.json'])(
    'refuses --repeat-each output (%s), whose repeats share a test id',
    (name) => {
      expect(() => parsePlaywrightJson(fixture(name), { testDir: 'tests', env: {} })).toThrow(
        new BakeVerifyError(
          'tests/search.spec.ts > finds a product [desktop] appears more than once',
          'Re-run Playwright without --repeat-each; it is not supported.',
        ),
      );
    },
  );

  it('stores a negative duration as null instead of rejecting the report', () => {
    const parsed = parsePlaywrightJson(fixture('handmade-negative-duration.json'), {
      testDir: 'tests',
      env: {},
    });
    expect(parsed.results.map((r) => r.durationMs)).toEqual([null, 8, 5]);
    expect(parsed.outcomes[0]?.outcome).toBe('flaky');
  });
});

describe('invalid input', () => {
  it('rejects text that is not JSON', () => {
    expect(() => parsePlaywrightJson('{nope', { env: {} })).toThrow(BakeVerifyError);
    expect(() => parsePlaywrightJson('{nope', { env: {} })).toThrow(
      /^Playwright report is not valid JSON/,
    );
  });

  it('rejects a report without suites', () => {
    expect(() => parsePlaywrightJson('{"config":{"rootDir":"/x"}}', { env: {} })).toThrow(
      /^Playwright report has an unexpected shape at suites:/,
    );
  });

  it('names the path of an unknown attempt status', () => {
    const bad = fixture('handmade-interrupted.json').replace('"interrupted"', '"crashed"');
    expect(() => parsePlaywrightJson(bad, { env: {} })).toThrow(
      /at suites\[0\]\.specs\[0\]\.tests\[0\]\.results\[1\]\.status:/,
    );
  });
});
