import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { AttemptStatus, Outcome } from '../core/flaky/outcome.js';
import { BakeVerifyError } from '../errors.js';

// Rows shared by the result adapters (playwright-json, allure); ingest writes them (02 §6).
export interface ParsedRun {
  id: string;
  source: 'playwright-json' | 'allure';
  commitSha: string;
  branch: string | null;
  startedAt: string | null;
  ciUrl: string | null;
}
export interface ParsedTestCase {
  id: string;
  file: string;
  titlePath: string[];
  project: string;
  tags: string[];
  annotations: { type: string; description?: string }[];
  expectedStatus: AttemptStatus;
}
export interface ParsedResult {
  runId: string;
  testId: string;
  attempt: number;
  status: AttemptStatus;
  /** null when the report has no usable duration (missing or negative). */
  durationMs: number | null;
  errorMessage: string | null;
  errorStack: string | null;
}
export interface ParsedOutcome {
  testId: string;
  outcome: Outcome;
  /** Playwright's own per-test status; null for Allure, which has none. */
  playwrightStatus: 'expected' | 'unexpected' | 'flaky' | 'skipped' | null;
}
export interface ParsedReport {
  run: ParsedRun;
  cases: ParsedTestCase[];
  results: ParsedResult[];
  outcomes: ParsedOutcome[];
  warnings: string[];
}
export interface ParseOptions {
  /** --commit from the CLI. */
  commit?: string;
  /** Repo-relative directory that Playwright's rootDir points at (project.testDir). */
  testDir?: string;
  env?: Record<string, string | undefined>;
}

export const sha16 = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
export const toPosix = (p: string) => p.replaceAll('\\', '/');
export const first = (...values: (string | undefined)[]) =>
  values.find((v) => v !== undefined && v !== '');
export const clean = (s: string | undefined) =>
  s === undefined ? null : stripVTControlCharacters(s);

/** A zod issue path as text, e.g. suites[0].specs[1].tests[0]. */
export const issuePath = (path: readonly PropertyKey[] = []) =>
  path
    .map((k, i) => (typeof k === 'number' ? `[${String(k)}]` : `${i ? '.' : ''}${String(k)}`))
    .join('');

/** decisions.md test id. */
export const testId = (file: string, titlePath: string[], project: string) =>
  sha16(`${file}\u0000${titlePath.join(' > ')}\u0000${project}`);

/** The testDir option, normalized to POSIX without a trailing slash; outside the repo is an error. */
export function normalizeTestDir(testDir = '.'): string {
  const dir = posix.normalize(toPosix(testDir)).replace(/\/$/, '');
  if (dir === '..' || dir.startsWith('../') || dir.startsWith('/')) {
    throw new BakeVerifyError(
      `testDir "${testDir}" is outside the repo`,
      'Set project.testDir relative to project.repoPath.',
    );
  }
  return dir;
}

/** Commit, branch and CI url (03 §2.1; decisions.md "Commit on PR runs"). */
export function ciContext(
  opts: ParseOptions,
  report: { hash?: string | undefined; branch?: string | undefined } = {},
): Pick<ParsedRun, 'commitSha' | 'branch' | 'ciUrl'> {
  const env = opts.env ?? process.env;
  const server = env.GITHUB_SERVER_URL;
  const repo = env.GITHUB_REPOSITORY;
  const runNo = env.GITHUB_RUN_ID;
  return {
    commitSha: first(opts.commit, env.GITHUB_SHA, env.CI_COMMIT_SHA, report.hash) ?? 'unknown',
    // GITHUB_HEAD_REF is the PR branch; GITHUB_REF_NAME is "13/merge" on PR runs.
    branch:
      first(env.GITHUB_HEAD_REF, env.GITHUB_REF_NAME, env.CI_COMMIT_REF_NAME, report.branch) ??
      null,
    ciUrl:
      server && repo && runNo
        ? `${server}/${repo}/actions/runs/${runNo}`
        : (first(env.CI_JOB_URL) ?? null),
  };
}
