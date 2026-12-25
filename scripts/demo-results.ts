// Writes 30 days of synthetic test results for the demo project (decisions.md "Demo results"):
// 60 runs, two a day on one commit per day, in the exact Playwright JSON reporter (1.66.1) and
// allure-playwright (3.16.0) result shapes. Every flake is planted on a fixed schedule.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AttemptStatus, testOutcome } from '../src/core/flaky/outcome.js';

const DAY_MS = 86_400_000;
const PROJECT = 'chromium';
const ROOT = '/work/demo-shop';
const RUNS = 60;

type Attempt = { status: AttemptStatus; durationMs: number; error?: string };
type DemoTest = {
  file: string;
  describe: string;
  title: string;
  /** Attempts in run i (day = floor(i / 2)); null when the test did not exist yet. */
  attempts: (i: number) => Attempt[] | null;
};

const pass = (durationMs: number): Attempt[] => [{ status: 'passed', durationMs }];
const STRICT =
  "Error: locator.click: Error: strict mode violation: getByRole('button', { name: 'Pay' }) resolved to 2 elements";
const TIMEOUT = 'Test timeout of 30000ms exceeded.';
const BAD_GATEWAY =
  'Error: expect(response).toBeOK() failed\n\nCall log:\n  - \u2192 DELETE https://shop.example/api/admin/users/42\n  - \u2190 503 Service Unavailable\n';

export const DEMO_TESTS: DemoTest[] = [
  {
    // P0, fails on a first attempt now and then (5%): escalated.
    file: 'checkout/payment.spec.ts',
    describe: 'checkout',
    title: 'pays by card',
    attempts: (i) =>
      i % 20 === 7
        ? [{ status: 'failed', durationMs: 3100, error: STRICT }, ...pass(2900)]
        : pass(3000),
  },
  {
    file: 'checkout/payment.spec.ts',
    describe: 'checkout',
    title: 'applies a voucher',
    attempts: () => pass(2500),
  },
  {
    // Slow, and times out on 15% of runs: quarantine, slowTimeout.
    file: 'admin/users.spec.ts',
    describe: 'admin',
    title: 'creates a user',
    attempts: (i) =>
      i % 7 === 0
        ? [{ status: 'timedOut', durationMs: 30_000, error: TIMEOUT }, ...pass(24_000)]
        : pass(24_000),
  },
  {
    // Fails all retries in the first run of some days and passes in the re-run: commit flakes.
    file: 'admin/users.spec.ts',
    describe: 'admin',
    title: 'deletes a user',
    attempts: (i) =>
      Math.floor(i / 2) % 6 === 1 && i % 2 === 0
        ? [0, 1, 2].map(() => ({ status: 'failed' as const, durationMs: 1800, error: BAD_GATEWAY }))
        : pass(1700),
  },
  { file: 'auth/login.spec.ts', describe: 'login', title: 'signs in', attempts: () => pass(1500) },
  {
    file: 'auth/login.spec.ts',
    describe: 'login',
    title: 'remembers the session',
    attempts: () => pass(1600),
  },
  {
    file: 'auth/logout.spec.ts',
    describe: 'logout',
    title: 'signs out',
    attempts: () => pass(1400),
  },
  {
    // Added two days ago: too few runs to rank.
    file: 'auth/logout.spec.ts',
    describe: 'logout',
    title: 'clears the cart',
    attempts: (i) => (i >= 56 ? pass(1300) : null),
  },
];

const hex = (s: string, n = 40) => createHash('sha1').update(s).digest('hex').slice(0, n);
const uuid = (s: string) => {
  const h = hex(s, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
const PW_STATUS = { passed: 'expected', failed: 'unexpected', flaky: 'flaky', skipped: 'skipped' };

type Planned = { test: DemoTest; attempts: Attempt[]; starts: number[] };

function plan(i: number, start: number): Planned[] {
  let clock = start + 1000;
  return DEMO_TESTS.flatMap((test) => {
    const attempts = test.attempts(i);
    if (attempts === null) return [];
    const starts = attempts.map((a) => {
      const at = clock;
      clock += a.durationMs + 200;
      return at;
    });
    return [{ test, attempts, starts }];
  });
}

function playwrightReport(i: number, sha: string, start: number): unknown {
  const planned = plan(i, start);
  const files = [...new Set(planned.map((p) => p.test.file))];
  const outcomes = planned.map((p) =>
    testOutcome(
      p.attempts.map((a) => a.status),
      'passed',
    ),
  );
  const count = (o: string) => outcomes.filter((x) => x === o).length;
  return {
    config: {
      configFile: `${ROOT}/playwright.config.ts`,
      rootDir: `${ROOT}/tests`,
      forbidOnly: false,
      fullyParallel: false,
      globalTimeout: 0,
      maxFailures: 0,
      metadata: {
        gitCommit: { hash: sha, shortHash: sha.slice(0, 7), branch: 'main' },
        actualWorkers: 1,
      },
      projects: [
        { name: PROJECT, retries: 2, repeatEach: 1, testDir: `${ROOT}/tests`, timeout: 30_000 },
      ],
      reporter: [['json', { outputFile: 'results.json' }]],
      version: '1.66.1',
      workers: 1,
    },
    suites: files.map((file) => {
      const inFile = planned.filter((p) => p.test.file === file);
      const describes = [...new Set(inFile.map((p) => p.test.describe))];
      return {
        title: file,
        file,
        line: 0,
        column: 0,
        specs: [],
        suites: describes.map((describe, d) => ({
          title: describe,
          file,
          line: 3,
          column: 6,
          specs: inFile
            .filter((p) => p.test.describe === describe)
            .map((p, s) => {
              const outcome = testOutcome(
                p.attempts.map((a) => a.status),
                'passed',
              );
              return {
                title: p.test.title,
                ok: outcome !== 'failed',
                tags: [],
                tests: [
                  {
                    timeout: 30_000,
                    annotations: [],
                    expectedStatus: 'passed',
                    projectId: PROJECT,
                    projectName: PROJECT,
                    results: p.attempts.map((a, retry) => ({
                      workerIndex: retry,
                      parallelIndex: 0,
                      status: a.status,
                      duration: a.durationMs,
                      errors: a.error === undefined ? [] : [{ message: a.error }],
                      stdout: [],
                      stderr: [],
                      retry,
                      startTime: new Date(p.starts[retry] ?? start).toISOString(),
                      annotations: [],
                      attachments: [],
                      ...(a.error === undefined
                        ? {}
                        : {
                            error: {
                              message: a.error,
                              stack: `${a.error}\n    at ${ROOT}/tests/${file}:${String(5 + s * 6)}:5`,
                            },
                          }),
                    })),
                    status: PW_STATUS[outcome],
                  },
                ],
                id: hex(`${file}${p.test.title}`, 20),
                file,
                line: 5 + s * 6,
                column: 3 + d,
              };
            }),
        })),
      };
    }),
    errors: [],
    stats: {
      startTime: new Date(start).toISOString(),
      duration: Math.max(...planned.flatMap((p) => p.starts)) - start + 30_000,
      expected: count('passed'),
      skipped: count('skipped'),
      unexpected: count('failed'),
      flaky: count('flaky'),
    },
  };
}

const ALLURE_STATUS = {
  passed: 'passed',
  failed: 'failed',
  timedOut: 'broken',
  skipped: 'skipped',
  interrupted: 'unknown',
};

function allureResults(i: number, start: number): { name: string; body: unknown }[] {
  return plan(i, start).flatMap(({ test, attempts, starts }) => {
    const fullName = `${test.file} › ${test.describe} › ${test.title}`;
    return attempts.map((a, retry) => {
      const id = uuid(`${String(i)}${fullName}${String(retry)}`);
      const begin = starts[retry] ?? start;
      return {
        name: `${id}-result.json`,
        body: {
          uuid: id,
          name: test.title,
          historyId: `${hex(fullName, 32)}:${hex(PROJECT, 32)}`,
          status: ALLURE_STATUS[a.status],
          statusDetails: a.error === undefined ? {} : { message: a.error, trace: a.error },
          stage: 'finished',
          steps: [],
          attachments: [],
          parameters: [
            { name: 'Project', value: PROJECT },
            ...(retry > 0 ? [{ name: 'Retry', value: String(retry), excluded: true }] : []),
          ],
          labels: [
            { name: 'language', value: 'javascript' },
            { name: 'framework', value: 'playwright' },
            { name: 'package', value: `demo-shop.${test.file.replaceAll('/', '.')}` },
            { name: 'titlePath', value: ` > ${PROJECT} > ${test.file} > ${test.describe}` },
            { name: 'host', value: 'demo-host' },
            { name: 'thread', value: 'demo-thread' },
            { name: 'parentSuite', value: PROJECT },
            { name: 'suite', value: test.file },
            { name: 'subSuite', value: test.describe },
          ],
          links: [],
          start: begin,
          testCaseId: hex(fullName, 32),
          fullName,
          titlePath: ['demo-shop', ...test.file.split('/'), test.describe],
          stop: begin + a.durationMs,
        },
      };
    });
  });
}

/**
 * Writes <target>/results/: run-NN.json (Playwright JSON) and, for runs 5, 17, 29, 41 and 53,
 * run-NN-allure/ (allure-results). Returns the paths in run order.
 */
export function buildDemoResults(target: string, now: Date): string[] {
  const dir = join(target, 'results');
  mkdirSync(dir, { recursive: true });
  const paths: string[] = [];
  for (let i = 0; i < RUNS; i++) {
    const start = now.getTime() - (29.9 - i * 0.5) * DAY_MS;
    const sha = hex(`demo-commit-${String(Math.floor(i / 2))}`);
    const n = String(i).padStart(2, '0');
    // Allure results carry no commit, so these runs are stored as "unknown" and never join a
    // commit-flake group; they sit on runs without planted flakes.
    if (i % 12 === 5) {
      const folder = join(dir, `run-${n}-allure`);
      mkdirSync(folder);
      for (const { name, body } of allureResults(i, start)) {
        writeFileSync(join(folder, name), `${JSON.stringify(body, null, 2)}\n`);
      }
      paths.push(folder);
    } else {
      const file = join(dir, `run-${n}.json`);
      writeFileSync(file, `${JSON.stringify(playwrightReport(i, sha, start), null, 2)}\n`);
      paths.push(file);
    }
  }
  return paths;
}
