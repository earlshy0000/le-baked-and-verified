import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '../../src/adapters/db.js';
import { parsePlaywrightJson } from '../../src/adapters/playwright-json.js';
import type { ParsedReport } from '../../src/adapters/results.js';
import { readFlakyInput, recentFailures, storeReport } from '../../src/adapters/results-db.js';

const basicText = readFileSync(
  new URL('../fixtures/playwright/basic.json', import.meta.url),
  'utf8',
);
const basic = parsePlaywrightJson(basicText, { testDir: 'tests', env: {} });

/** A one-test report; ids are fixed, so different runs share the test case. */
function tiny(o: {
  runId: string;
  startedAt: string | null;
  tags?: string[];
  source?: ParsedReport['run']['source'];
  commitSha?: string;
  status?: 'passed' | 'failed';
  expectedStatus?: 'passed' | 'failed';
}): ParsedReport {
  return {
    run: {
      id: o.runId,
      source: o.source ?? 'playwright-json',
      commitSha: o.commitSha ?? 'abc',
      branch: 'main',
      startedAt: o.startedAt,
      ciUrl: null,
    },
    cases: [
      {
        id: 't1',
        file: 'tests/a.spec.ts',
        titlePath: ['a > b', 'c'],
        project: 'desktop',
        tags: o.tags ?? [],
        annotations: [{ type: 'issue', description: 'DEMO-1' }],
        expectedStatus: o.expectedStatus ?? 'passed',
      },
    ],
    results: [
      {
        runId: o.runId,
        testId: 't1',
        attempt: 0,
        status: o.status ?? 'passed',
        durationMs: 10,
        errorMessage: null,
        errorStack: null,
      },
    ],
    outcomes: [],
    warnings: [],
  };
}

let tmp: string;
let db: DatabaseSync;
const count = (table: string) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const rows = (sql: string) => db.prepare(sql).all();

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'results-db-'));
  db = openDb(join(tmp, 'db.sqlite'));
});
afterEach(() => {
  db.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('storeReport', () => {
  it('stores the run, its test cases and every attempt', () => {
    expect(storeReport(db, basic)).toEqual({
      status: 'ingested',
      runId: basic.run.id,
      tests: 16,
      results: 26,
      warnings: [],
    });
    expect([count('test_run'), count('test_case'), count('test_result')]).toEqual([1, 16, 26]);
  });

  it('does nothing the second time and says so', () => {
    storeReport(db, basic);
    expect(storeReport(db, basic)).toMatchObject({
      status: 'already-ingested',
      tests: 0,
      results: 0,
    });
    expect([count('test_run'), count('test_case'), count('test_result')]).toEqual([1, 16, 26]);
  });

  it('stores title paths and tags as JSON arrays, and expected status per result', () => {
    storeReport(
      db,
      tiny({
        runId: 'r1',
        startedAt: '2026-12-01T00:00:00Z',
        tags: ['smoke'],
        expectedStatus: 'failed',
        status: 'failed',
      }),
    );
    expect(rows('SELECT title_path, tags, annotations FROM test_case')).toEqual([
      {
        title_path: '["a > b","c"]',
        tags: '["smoke"]',
        annotations: '[{"type":"issue","description":"DEMO-1"}]',
      },
    ]);
    expect(rows('SELECT status, expected_status FROM test_result')).toEqual([
      { status: 'failed', expected_status: 'failed' },
    ]);
  });

  it('keeps the tags of the newest run by startedAt, not the last ingested', () => {
    storeReport(db, tiny({ runId: 'new', startedAt: '2026-12-10T08:00:00Z', tags: ['smoke'] }));
    storeReport(
      db,
      tiny({ runId: 'old', startedAt: '2026-12-01T08:00:00.500Z', tags: ['legacy'] }),
    );
    expect(rows('SELECT tags, meta_started_at FROM test_case')).toEqual([
      { tags: '["smoke"]', meta_started_at: '2026-12-10T08:00:00.000Z' },
    ]);
    storeReport(db, tiny({ runId: 'newer', startedAt: '2026-12-10T08:00:00.001Z', tags: ['p0'] }));
    expect(rows('SELECT tags FROM test_case')).toEqual([{ tags: '["p0"]' }]);
  });

  it('does not let a run without startedAt replace dated tags', () => {
    storeReport(db, tiny({ runId: 'dated', startedAt: '2026-12-10T08:00:00Z', tags: ['smoke'] }));
    storeReport(db, tiny({ runId: 'undated', startedAt: null, tags: ['other'] }));
    expect(rows('SELECT tags FROM test_case')).toEqual([{ tags: '["smoke"]' }]);
  });

  it('normalizes startedAt to toISOString form', () => {
    storeReport(db, tiny({ runId: 'r1', startedAt: '2026-12-10T08:00:00Z' }));
    expect(rows('SELECT started_at FROM test_run')).toEqual([
      { started_at: '2026-12-10T08:00:00.000Z' },
    ]);
  });

  it('rolls back the whole report when one row fails', () => {
    const bad = tiny({ runId: 'bad', startedAt: '2026-12-10T08:00:00Z' });
    bad.results.push({ ...bad.results[0], attempt: 1, status: 'bogus' as never } as never);
    expect(() => storeReport(db, bad)).toThrow(/CHECK/);
    expect([count('test_run'), count('test_case'), count('test_result')]).toEqual([0, 0, 0]);
    expect(db.isTransaction).toBe(false);
  });
});

describe('cross-format warning (decisions.md)', () => {
  const pw = tiny({ runId: 'pw', startedAt: '2026-12-10T08:00:00Z', commitSha: 'abc' });
  const allure = (startedAt: string, commitSha = 'abc') =>
    tiny({ runId: `al-${startedAt}`, startedAt, commitSha, source: 'allure' });

  it('warns for the same commit from the other format within 10 minutes', () => {
    storeReport(db, pw);
    expect(storeReport(db, allure('2026-12-10T08:02:00Z')).warnings).toEqual([
      'run al-2026-12-10T08:02:00Z (allure) has the same commit abc as run pw (playwright-json) and starts 2 minutes apart: it may be the same run ingested as Playwright JSON and Allure, and its results would count twice',
    ]);
  });

  it('warns at exactly 10 minutes, not 11, and never for an unknown commit', () => {
    storeReport(db, pw);
    expect(storeReport(db, allure('2026-12-10T08:10:00Z')).warnings).toHaveLength(1);
    expect(storeReport(db, allure('2026-12-10T08:11:00Z')).warnings).toEqual([]);
    storeReport(
      db,
      tiny({ runId: 'pw-unknown', startedAt: '2026-12-11T08:00:00Z', commitSha: 'unknown' }),
    );
    expect(storeReport(db, allure('2026-12-11T08:01:00Z', 'unknown')).warnings).toEqual([]);
  });

  it('does not warn for two runs of the same format', () => {
    storeReport(db, pw);
    expect(
      storeReport(db, tiny({ runId: 'pw2', startedAt: '2026-12-10T08:01:00Z', commitSha: 'abc' }))
        .warnings,
    ).toEqual([]);
  });
});

describe('readFlakyInput', () => {
  it('reads runs, tests and attempts back into core shapes', () => {
    storeReport(
      db,
      tiny({
        runId: 'r1',
        startedAt: '2026-12-10T08:00:00Z',
        status: 'failed',
        expectedStatus: 'failed',
      }),
    );
    expect(readFlakyInput(db)).toEqual({
      runs: [
        {
          id: 'r1',
          commitSha: 'abc',
          startedAt: '2026-12-10T08:00:00.000Z',
          branch: 'main',
          ciUrl: null,
        },
      ],
      tests: [{ id: 't1', file: 'tests/a.spec.ts', titlePath: ['a > b', 'c'], project: 'desktop' }],
      attempts: [
        {
          runId: 'r1',
          testId: 't1',
          attempt: 0,
          status: 'failed',
          expectedStatus: 'failed',
          durationMs: 10,
          errorMessage: null,
        },
      ],
    });
  });

  it('round-trips the real fixture', () => {
    storeReport(db, basic);
    const input = readFlakyInput(db);
    expect([input.runs.length, input.tests.length, input.attempts.length]).toEqual([1, 16, 26]);
    expect(input.attempts.filter((a) => a.expectedStatus === 'failed')).toHaveLength(2);
  });
});

describe('recentFailures (input for flaky.root-cause)', () => {
  const failing = (
    runId: string,
    startedAt: string,
    message: string,
    status: 'failed' | 'timedOut' = 'failed',
  ) => {
    const r = tiny({ runId, startedAt, status: 'failed' });
    const [res] = r.results;
    if (!res) throw new Error('fixture');
    r.results = [
      { ...res, status, errorMessage: message, errorStack: `${message}\n    at a.spec.ts:1:1` },
    ];
    return r;
  };

  it('gives the newest distinct failures first, at most the limit', () => {
    storeReport(db, failing('r1', '2026-12-01T08:00:00Z', 'Error: oldest'));
    storeReport(db, failing('r2', '2026-12-02T08:00:00Z', 'Error: same'));
    storeReport(db, failing('r3', '2026-12-03T08:00:00Z', 'Error: same'));
    storeReport(
      db,
      failing('r4', '2026-12-04T08:00:00Z', 'Test timeout of 30000ms exceeded.', 'timedOut'),
    );
    storeReport(db, tiny({ runId: 'r5', startedAt: '2026-12-05T08:00:00Z' }));
    expect(recentFailures(db, 't1', 2)).toEqual([
      {
        status: 'timedOut',
        message: 'Test timeout of 30000ms exceeded.',
        stack: 'Test timeout of 30000ms exceeded.\n    at a.spec.ts:1:1',
      },
      { status: 'failed', message: 'Error: same', stack: 'Error: same\n    at a.spec.ts:1:1' },
    ]);
    expect(recentFailures(db, 't1', 3).map((f) => f.message)).toEqual([
      'Test timeout of 30000ms exceeded.',
      'Error: same',
      'Error: oldest',
    ]);
    expect(recentFailures(db, 'nope', 3)).toEqual([]);
  });
});
