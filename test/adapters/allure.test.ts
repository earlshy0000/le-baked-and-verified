import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAllureResults, readAllureDir } from '../../src/adapters/allure.js';
import { parsePlaywrightJson } from '../../src/adapters/playwright-json.js';
import { sha16 } from '../../src/adapters/results.js';
import { BakeVerifyError } from '../../src/errors.js';

const FIXTURES = new URL('../fixtures/', import.meta.url).pathname;
const dir = (name: string) => readAllureDir(join(FIXTURES, 'allure', name));
const opts = { testDir: './tests', env: {} };

const basicFiles = await dir('basic');
const basic = parseAllureResults(basicFiles, opts);
const playwright = parsePlaywrightJson(
  readFileSync(join(FIXTURES, 'playwright/basic.json'), 'utf8'),
  opts,
);

const caseNamed = (title: string, project = 'desktop') => {
  const c = basic.cases.find((x) => x.titlePath.at(-1) === title && x.project === project);
  if (!c) throw new Error(`no case ${title} [${project}]`);
  return c;
};
const resultsOf = (id: string) => basic.results.filter((r) => r.testId === id);
const outcomeOf = (id: string) => basic.outcomes.find((o) => o.testId === id)?.outcome;

describe('parseAllureResults on basic/ (allure-playwright 3.16.0)', () => {
  it('reads only the *-result.json files', () => {
    expect(basicFiles).toHaveLength(26);
  });

  it('gives each test the same id as the Playwright JSON adapter', () => {
    expect(basic.cases).toHaveLength(16);
    expect(new Set(basic.cases.map((c) => c.id))).toEqual(
      new Set(playwright.cases.map((c) => c.id)),
    );
  });

  it('builds file, titlePath and project like the Playwright adapter', () => {
    expect(caseNamed('pays with a valid card', 'mobile')).toMatchObject({
      file: 'tests/checkout/pay.spec.ts',
      titlePath: ['checkout', 'card', 'pays with a valid card'],
      project: 'mobile',
      tags: ['smoke'],
      annotations: [],
    });
  });

  it('groups retries by test id and numbers them by start', () => {
    const pw = (id: string) =>
      playwright.results.filter((r) => r.testId === id).map((r) => r.attempt);
    for (const c of basic.cases) expect(resultsOf(c.id).map((r) => r.attempt)).toEqual(pw(c.id));
  });

  it('maps broken to failed (Allure writes timeouts as broken)', () => {
    expect(resultsOf(caseNamed('confirms within the timeout').id).map((r) => r.status)).toEqual([
      'failed',
      'failed',
      'failed',
    ]);
  });

  it('gives the same outcome as the Playwright adapter for every test', () => {
    const pw = new Map(playwright.outcomes.map((o) => [o.testId, o.outcome]));
    for (const o of basic.outcomes) expect(o.outcome).toBe(pw.get(o.testId));
    expect(outcomeOf(caseNamed('applies a voucher on retry').id)).toBe('flaky');
    expect(outcomeOf(caseNamed('rejects an empty query').id)).toBe('passed');
    expect(basic.outcomes.every((o) => o.playwrightStatus === null)).toBe(true);
  });

  it('takes the error from statusDetails and the duration from stop - start', () => {
    const [first] = resultsOf(caseNamed('rejects an expired card').id);
    expect(first?.errorMessage).toContain('expect(received).toBe(expected)');
    expect(first?.errorStack).toContain('/work/demo/tests/checkout/pay.spec.ts');
    expect(basic.results.every((r) => r.durationMs !== null && r.durationMs >= 0)).toBe(true);
  });

  it('builds the run from the earliest start, with no warnings', () => {
    const earliest = Math.min(
      ...basicFiles.map((f) => (JSON.parse(f.text) as { start: number }).start),
    );
    expect(basic.run).toMatchObject({
      source: 'allure',
      commitSha: 'unknown',
      branch: null,
      ciUrl: null,
      startedAt: new Date(earliest).toISOString(),
    });
    expect(basic.warnings).toEqual([]);
  });
});

describe('run id', () => {
  it('hashes the sorted file names and contents', () => {
    const sorted = [...basicFiles].sort((a, b) => (a.name < b.name ? -1 : 1));
    expect(basic.run.id).toBe(sha16(sorted.map((f) => `${f.name}\u0000${f.text}\u0000`).join('')));
  });

  it('ignores file order, and changes when one byte changes', () => {
    expect(parseAllureResults([...basicFiles].reverse(), opts)).toEqual(basic);
    const [head, ...rest] = basicFiles;
    if (!head) throw new Error('no files');
    const changed = parseAllureResults([{ ...head, text: `${head.text}\n` }, ...rest], opts);
    expect(changed.run.id).not.toBe(basic.run.id);
  });
});

describe('commit and branch', () => {
  it('uses --commit, then GITHUB_SHA, then CI_COMMIT_SHA', () => {
    const run = (o: object) => parseAllureResults(basicFiles, { ...opts, ...o }).run;
    expect(run({ commit: 'c1', env: { GITHUB_SHA: 'g1' } }).commitSha).toBe('c1');
    expect(run({ env: { GITHUB_SHA: 'g1', CI_COMMIT_SHA: 'l1' } }).commitSha).toBe('g1');
    expect(run({ env: { CI_COMMIT_SHA: 'l1', GITHUB_HEAD_REF: 'feat/x' } })).toMatchObject({
      commitSha: 'l1',
      branch: 'feat/x',
    });
  });
});

describe('hand-made fixtures', () => {
  it('orders attempts by start, then stop, then file name', async () => {
    const parsed = parseAllureResults(await dir('handmade-edge'), { testDir: 'tests', env: {} });
    const ties = parsed.cases.find((c) => c.titlePath[0] === 'orders ties');
    expect(
      parsed.results
        .filter((r) => r.testId === ties?.id)
        .map((r) => [r.attempt, r.status, r.durationMs]),
    ).toEqual([
      [0, 'passed', 10],
      [1, 'failed', 10],
      [2, 'failed', 20],
    ]);
  });

  it('stores unknown as interrupted, and a missing stop as a null duration', async () => {
    const parsed = parseAllureResults(await dir('handmade-edge'), { testDir: 'tests', env: {} });
    const unknown = parsed.cases.find((c) => c.titlePath[0] === 'status unknown');
    expect(parsed.results.filter((r) => r.testId === unknown?.id)).toMatchObject([
      { attempt: 0, status: 'interrupted', durationMs: null },
    ]);
    expect(parsed.outcomes.find((o) => o.testId === unknown?.id)?.outcome).toBe('skipped');
  });

  it('warns when historyId disagrees with our grouping', async () => {
    const parsed = parseAllureResults(await dir('handmade-edge'), { testDir: 'tests', env: {} });
    expect(parsed.warnings).toEqual([
      'tests/search.spec.ts > historyId differs [desktop]: its result files have different historyIds (hX, hY)',
      'historyId hB is shared by tests/search.spec.ts > status unknown [desktop] and tests/search.spec.ts > historyId shared [desktop]',
    ]);
  });

  it('warns when one test’s attempts start more than 1 hour apart', async () => {
    const parsed = parseAllureResults(await dir('handmade-several-runs'), {
      testDir: 'tests',
      env: {},
    });
    expect(parsed.warnings).toEqual([
      'tests/search.spec.ts > finds a product [desktop]: attempts start more than 1 hour apart; folder may contain several runs; clean allure-results before each run',
    ]);
  });

  it('warns when one test has the same retry number twice, even seconds apart', async () => {
    const parsed = parseAllureResults(await dir('handmade-repeat-each'), {
      testDir: 'tests',
      env: {},
    });
    expect(parsed.warnings).toEqual([
      'tests/search.spec.ts > finds a product [desktop]: retry 0 appears more than once; folder may contain several runs or --repeat-each',
    ]);
  });

  it('does not warn at exactly 1 hour apart', async () => {
    const files = await dir('handmade-several-runs');
    const shifted = files.map((f) => ({
      ...f,
      text: f.text
        .replace('1767232800000', '1767229200000')
        .replace('1767232800012', '1767229200012'),
    }));
    expect(parseAllureResults(shifted, { testDir: 'tests', env: {} }).warnings).toEqual([]);
  });
});

describe('titles with separators and tags', () => {
  const odd = (cases: { titlePath: string[]; id: string; tags: string[] }[]) =>
    cases.map(({ titlePath, id, tags }) => ({ titlePath, id, tags }));

  it('gives the same titlePath, tags and ids as the Playwright adapter', async () => {
    const allure = parseAllureResults(await dir('handmade-odd-titles'), opts);
    const pw = parsePlaywrightJson(
      readFileSync(join(FIXTURES, 'playwright/handmade-odd-titles.json'), 'utf8'),
      opts,
    );
    const byPath = (a: { titlePath: string[] }, b: { titlePath: string[] }) =>
      a.titlePath.join('\u0000') < b.titlePath.join('\u0000') ? -1 : 1;
    expect(odd(allure.cases).sort(byPath)).toEqual(odd(pw.cases).sort(byPath));
    expect(
      odd(allure.cases)
        .map((c) => c.titlePath)
        .sort(),
    ).toEqual([
      ['@smoke'],
      ['a > b', 'gt in the describe'],
      ['menu', 'home › cart'],
      ['x › y', 'z'],
    ]);
    expect(allure.cases.find((c) => c.titlePath[0] === '@smoke')?.tags).toEqual(['smoke']);
    expect(allure.warnings).toEqual([]);
  });
});

describe('invalid input', () => {
  const one = (patch: (r: Record<string, unknown>) => void) => {
    const r = JSON.parse(
      readFileSync(join(FIXTURES, 'allure/handmade-edge/a-result.json'), 'utf8'),
    ) as Record<string, unknown>;
    patch(r);
    return [{ name: 'x-result.json', text: JSON.stringify(r) }];
  };

  it('names the file that is not JSON', () => {
    expect(() => parseAllureResults([{ name: 'x-result.json', text: '{nope' }], opts)).toThrow(
      /^x-result\.json is not valid JSON/,
    );
  });

  it('names the file and path of a bad field', () => {
    expect(() =>
      parseAllureResults(
        one((r) => (r.status = 'crashed')),
        opts,
      ),
    ).toThrow(/^x-result\.json has an unexpected shape at status:/);
  });

  it('refuses a result without the titlePath label', () => {
    expect(() =>
      parseAllureResults(
        one((r) => (r.labels = [])),
        opts,
      ),
    ).toThrow(
      new BakeVerifyError(
        'x-result.json has no usable titlePath label, so its project is unknown',
        'Use results written by allure-playwright 3.x.',
      ),
    );
  });

  it('refuses a result without the titlePath array', () => {
    expect(() =>
      parseAllureResults(
        one((r) => delete r.titlePath),
        opts,
      ),
    ).toThrow(/^x-result\.json has an unexpected shape at titlePath:/);
  });

  it('refuses a fullName that does not start with the titlePath describes', () => {
    expect(() =>
      parseAllureResults(
        one((r) => {
          r.labels = [{ name: 'titlePath', value: ' > desktop > search.spec.ts > outer' }];
          r.titlePath = ['demo', 'search.spec.ts', 'outer'];
          r.fullName = 'search.spec.ts › other › orders ties';
        }),
        opts,
      ),
    ).toThrow(/^x-result\.json: fullName does not match its titlePath/);
  });

  it('refuses a legacy fullName', () => {
    expect(() =>
      parseAllureResults(
        one((r) => (r.fullName = 'search.spec.ts#orders ties')),
        opts,
      ),
    ).toThrow(
      new BakeVerifyError(
        'x-result.json has a fullName without " › " separators: search.spec.ts#orders ties',
        'Turn off useLegacyFullName in the allure-playwright options.',
      ),
    );
  });

  it('refuses an empty list of files', () => {
    expect(() => parseAllureResults([], opts)).toThrow(BakeVerifyError);
  });
});

describe('readAllureDir', () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'allure-'));
  });
  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  it('reads only *-result.json files, sorted by name', async () => {
    for (const f of [
      'b-result.json',
      'a-result.json',
      'c-container.json',
      'd-attachment.md',
      'executor.json',
    ])
      writeFileSync(join(tmp, f), f);
    mkdirSync(join(tmp, 'sub-result.json'));
    expect(await readAllureDir(tmp)).toEqual([
      { name: 'a-result.json', text: 'a-result.json' },
      { name: 'b-result.json', text: 'b-result.json' },
    ]);
  });

  it('refuses a missing folder', async () => {
    await expect(readAllureDir(join(tmp, 'nope'))).rejects.toThrow(
      /allure-results folder not found/,
    );
  });

  it('refuses a folder without result files', async () => {
    await expect(readAllureDir(tmp)).rejects.toThrow(/no \*-result\.json files/);
  });
});
