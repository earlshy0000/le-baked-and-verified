import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localDate, renderAuditMarkdown, writeReport } from '../../src/adapters/report-markdown.js';
import { buildAuditModel } from '../../src/core/report/model.js';
import { BakeVerifyError } from '../../src/errors.js';
import { buildFlakeModel } from '../../src/core/report/flake.js';
import { assessment, input } from '../core/report/fixtures.js';
import { flakeInput } from '../core/report/flake-fixtures.js';

// Pin the local time zone so the header and file date are deterministic. Set at load time,
// before `md` below is rendered (beforeAll would run too late; CI runs in UTC).
const originalTz = process.env.TZ;
process.env.TZ = 'Asia/Manila';
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

const model = buildAuditModel(
  input(
    [
      assessment('checkout', 'P0', 18.9, 3),
      assessment('admin', 'P1', 4.2, 1, {
        overrides: [
          { rule: 'floorP1IfImpact', dimensions: ['dataIntegrity'], from: 'P3', to: 'P1' },
        ],
      }),
      assessment('almost-ten', 'P2', 9.96, 1),
    ],
    {
      featureNames: { checkout: 'Checkout | payment', admin: 'Admin', 'almost-ten': 'Almost ten' },
      warnings: [{ featureId: 'admin', message: 'churn unknown: no mapping globs' }],
    },
  ),
);
const md = renderAuditMarkdown(model);

describe('renderAuditMarkdown', () => {
  it('has the title, local generated time and sections 1–6 in order: no results, no section 5', () => {
    expect(md.startsWith('# Risk audit: demo-shop\n')).toBe(true);
    expect(md).toContain('Generated 2026-12-19 08:00 (UTC+08:00)');
    const headings = md.split('\n').filter((l) => l.startsWith('## '));
    expect(headings).toEqual([
      '## 1. Executive summary',
      '## 2. Risk matrix',
      '## 3. Tier table',
      '## 4. Coverage gaps',
      '## 5. Recommended plan',
      '## 6. Method appendix',
    ]);
  });

  it('draws the risk matrix as a 5 × 5 grid of feature numbers, with a legend', () => {
    expect(md).toContain(
      [
        '| Impact \\ Likelihood | 1 | 2 | 3 | 4 | 5 |',
        '| --- | --- | --- | --- | --- | --- |',
        '| 5 |  |  |  |  |  |',
        '| 4 |  |  |  |  |  |',
        '| 3 |  |  |  |  |  |',
        '| 2 |  | 2 |  |  | 1, 3 |',
        '| 1 |  |  |  |  |  |',
      ].join('\n'),
    );
    expect(md).toContain('| 1 | Checkout \\| payment (`checkout`) | P0 | 2.0 | 9.5 |');
  });

  it('never prints a placeholder for section 5 (Earl, 2026-12-25)', () => {
    expect(md).not.toContain('Not yet in the audit');
    expect(md).not.toContain('bake-verify flaky');
  });

  it('with ingested results: section 5 has the pass rate, the flake top 10 and slow tests', () => {
    const withSuite = renderAuditMarkdown(
      buildAuditModel(
        input([assessment('checkout', 'P0', 18.9, 3)], {
          suite: {
            windowDays: 30,
            runs: 60,
            passRate: 0.988,
            flake: buildFlakeModel(flakeInput()),
          },
        }),
      ),
    );
    const headings = withSuite.split('\n').filter((l) => l.startsWith('## '));
    expect(headings.slice(4)).toEqual([
      '## 5. Existing suite health',
      '## 6. Recommended plan',
      '## 7. Method appendix',
    ]);
    const s5 = withSuite.slice(withSuite.indexOf('## 5.'), withSuite.indexOf('## 6.'));
    expect(s5).toContain('- Pass rate 98.8% over 60 runs in the last 30 days.');
    expect(s5).toContain('| Status | Tier | Flaky | Rate | Category | p95 | Test |');
    expect(s5).toContain('| quarantine | P0 | 3/30 |');
    expect(s5).toContain('Slow tests');
  });

  it('renders the summary as bullets', () => {
    for (const bullet of model.summary) expect(md).toContain(`- ${bullet}\n`);
  });

  it('renders the tier table with display rounding, plain notes and escaped pipes', () => {
    expect(md).toContain('| Feature | Score | Tier | Cadence | Notes |');
    expect(md).toContain(
      '| Checkout \\| payment (`checkout`) | 18.9 | P0 | Every PR + post-deploy smoke | - |',
    );
    expect(md).toContain(
      '| Raised from P3: Data integrity is rated 5. Code churn unknown: no source files are mapped to this feature, so churn counts as 1 (the lowest). |',
    );
    expect(md).toContain('| Almost ten (`almost-ten`) | 10.0 | P2 | Nightly | - |');
  });

  it('renders coverage gaps and the plan', () => {
    expect(md).toContain(
      '| Checkout \\| payment (`checkout`) | P0 | 3 | some paths have no tests |',
    );
    expect(md).toContain(
      'P0/P1 features where some or all paths have no tests (Test coverage gap 3 or more).',
    );
    expect(md).toContain('| Feature | Tier | Test coverage gap | Meaning |');
    expect(md).toContain('1. Checkout | payment (`checkout`): score 18.9, Test coverage gap 3');
  });

  it('renders the appendix: weights, thresholds, metrics, data notes', () => {
    expect(md).toContain('| Revenue | 0.30 |');
    expect(md).toContain('| Test coverage gap | 0.15 |');
    expect(md).toContain('P0 at 16 or more, P1 at 10, P2 at 5, otherwise P3');
    expect(md).toContain(
      '- Minimum tier: a feature with Revenue, Data integrity or Regulatory rated 5 or more is at least P1, whatever its score.',
    );
    expect(md).toContain(
      '| Fully tested (by tier) | features in the tier whose every path has tests, over the features in the tier |',
    );
    expect(md).toContain(
      '- Admin: code churn unknown: no source files are mapped to this feature, so churn counts as 1 (the lowest).',
    );
    expect(md).toContain('Code churn: lines changed in each feature');
    // No camelCase names, "safety floor" or "mapping globs" in client text (Earl, 2026-12-25).
    expect(md).not.toMatch(/\b[a-z]+[A-Z][a-z]+\b|safety floor|mapping globs/);
  });

  it('says so when there are no gaps, no P0 and no data notes', () => {
    const empty = renderAuditMarkdown(buildAuditModel(input([assessment('a', 'P2', 6)])));
    expect(empty).toContain('None: every P0/P1 feature has matching tests on all its paths.');
    expect(empty).toContain('No P0 features.');
    expect(empty).toMatch(/### Data notes\n\nNone\.\n/);
  });

  it('ends with one newline and has no trailing spaces', () => {
    expect(md.endsWith('\n')).toBe(true);
    expect(md.endsWith('\n\n')).toBe(false);
    for (const line of md.split('\n')) expect(line).toBe(line.trimEnd());
  });
});

describe('localDate', () => {
  it('uses the local calendar date', () => {
    expect(localDate(new Date('2026-12-19T17:00:00Z'))).toBe('2026-12-20'); // 01:00 in Manila
  });
});

describe('writeReport', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bake-verify-report-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates the folder and writes the file', async () => {
    const path = await writeReport(join(dir, 'reports', 'nested'), 'a.md', 'hello\n', {
      force: false,
    });
    expect(readFileSync(path, 'utf8')).toBe('hello\n');
  });

  it('refuses to overwrite without force, and overwrites with it', async () => {
    writeFileSync(join(dir, 'a.md'), 'edited by hand');
    await expect(writeReport(dir, 'a.md', 'new', { force: false })).rejects.toThrow(
      new BakeVerifyError(
        `Report already exists: ${join(dir, 'a.md')}`,
        'Use --force to overwrite.',
      ),
    );
    expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe('edited by hand');
    await writeReport(dir, 'a.md', 'new', { force: true });
    expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe('new');
  });
});
