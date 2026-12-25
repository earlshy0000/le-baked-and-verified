// Stores parsed reports in test_run / test_case / test_result and reads them back for core/flaky.
import type { DatabaseSync } from 'node:sqlite';
import type { AttemptStatus } from '../core/flaky/outcome.js';
import type { FlakyInput } from '../core/flaky/types.js';
import type { ParsedReport } from './results.js';

/** decisions.md "Cross-format runs": the same commit from the other format this close is suspect. */
const SAME_RUN_MS = 10 * 60 * 1000;

export interface StoreResult {
  status: 'ingested' | 'already-ingested';
  runId: string;
  tests: number;
  results: number;
  warnings: string[];
}

const iso = (s: string | null) => (s === null ? null : new Date(s).toISOString());

function crossFormatWarnings(db: DatabaseSync, run: ParsedReport['run'], startedAt: string | null) {
  if (run.commitSha === 'unknown' || startedAt === null) return [];
  const others = db
    .prepare(
      'SELECT id, source, started_at FROM test_run WHERE commit_sha = ? AND source <> ? AND started_at IS NOT NULL ORDER BY started_at',
    )
    .all(run.commitSha, run.source) as { id: string; source: string; started_at: string }[];
  return others.flatMap((o) => {
    const apart = Math.abs(Date.parse(o.started_at) - Date.parse(startedAt));
    if (apart > SAME_RUN_MS) return [];
    const minutes = Math.round(apart / 60_000);
    return [
      `run ${run.id} (${run.source}) has the same commit ${run.commitSha} as run ${o.id} (${o.source}) and starts ${String(minutes)} minute${minutes === 1 ? '' : 's'} apart: it may be the same run ingested as Playwright JSON and Allure, and its results would count twice`,
    ];
  });
}

/**
 * One report in one transaction: nothing is stored if any row fails. A run id that is already
 * there means the same report bytes (03 §2.1 idempotent ingest), so nothing is written.
 */
export function storeReport(db: DatabaseSync, report: ParsedReport): StoreResult {
  const { run } = report;
  const startedAt = iso(run.startedAt);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare('SELECT 1 FROM test_run WHERE id = ?').get(run.id)) {
      db.exec('COMMIT');
      return { status: 'already-ingested', runId: run.id, tests: 0, results: 0, warnings: [] };
    }
    const warnings = crossFormatWarnings(db, run, startedAt);
    db.prepare(
      'INSERT INTO test_run (id, source, commit_sha, branch, started_at, ci_url) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(run.id, run.source, run.commitSha, run.branch, startedAt, run.ciUrl);

    // Tags and annotations come from the newest run by started_at, not the last one ingested
    // (decisions.md); an undated run only fills a case nothing dated has set.
    const upsertCase =
      db.prepare(`INSERT INTO test_case (id, file, title_path, project, tags, annotations, meta_started_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET tags = excluded.tags, annotations = excluded.annotations,
        meta_started_at = excluded.meta_started_at
      WHERE test_case.meta_started_at IS NULL
        OR (excluded.meta_started_at IS NOT NULL AND excluded.meta_started_at >= test_case.meta_started_at)`);
    const expected = new Map<string, AttemptStatus>();
    for (const c of report.cases) {
      expected.set(c.id, c.expectedStatus);
      upsertCase.run(
        c.id,
        c.file,
        JSON.stringify(c.titlePath),
        c.project,
        JSON.stringify(c.tags),
        JSON.stringify(c.annotations),
        startedAt,
      );
    }
    const insertResult = db.prepare(`INSERT INTO test_result
      (run_id, test_id, attempt, status, expected_status, duration_ms, error_message, error_stack)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of report.results) {
      insertResult.run(
        r.runId,
        r.testId,
        r.attempt,
        r.status,
        expected.get(r.testId) ?? 'passed',
        r.durationMs,
        r.errorMessage,
        r.errorStack,
      );
    }
    db.exec('COMMIT');
    return {
      status: 'ingested',
      runId: run.id,
      tests: report.cases.length,
      results: report.results.length,
      warnings,
    };
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}

// shortcut: reads every stored run; core filters the window. Fine for one project's months of
// local runs; add a started_at filter in SQL if databases grow to millions of results.
export function readFlakyInput(db: DatabaseSync): FlakyInput {
  const runs = db
    .prepare(
      'SELECT id, commit_sha, started_at, branch, ci_url FROM test_run ORDER BY started_at, id',
    )
    .all() as {
    id: string;
    commit_sha: string;
    started_at: string | null;
    branch: string | null;
    ci_url: string | null;
  }[];
  const tests = db
    .prepare('SELECT id, file, title_path, project FROM test_case ORDER BY id')
    .all() as {
    id: string;
    file: string;
    title_path: string;
    project: string;
  }[];
  const attempts = db
    .prepare(
      'SELECT run_id, test_id, attempt, status, expected_status, duration_ms, error_message FROM test_result ORDER BY run_id, test_id, attempt',
    )
    .all() as {
    run_id: string;
    test_id: string;
    attempt: number;
    status: AttemptStatus;
    expected_status: AttemptStatus;
    duration_ms: number | null;
    error_message: string | null;
  }[];
  return {
    runs: runs.map((r) => ({
      id: r.id,
      commitSha: r.commit_sha,
      startedAt: r.started_at,
      branch: r.branch,
      ciUrl: r.ci_url,
    })),
    tests: tests.map((t) => ({
      id: t.id,
      file: t.file,
      titlePath: JSON.parse(t.title_path) as string[],
      project: t.project,
    })),
    attempts: attempts.map((a) => ({
      runId: a.run_id,
      testId: a.test_id,
      attempt: a.attempt,
      status: a.status,
      expectedStatus: a.expected_status,
      durationMs: a.duration_ms,
      errorMessage: a.error_message,
    })),
  };
}

export interface FailureInput {
  status: AttemptStatus;
  message: string;
  stack: string | null;
}

/** The newest failed or timed-out attempts of one test, one per distinct message (04 §5.1). */
export function recentFailures(db: DatabaseSync, testId: string, limit: number): FailureInput[] {
  const rows = db
    .prepare(
      `SELECT r.status, r.error_message, r.error_stack FROM test_result r JOIN test_run t ON t.id = r.run_id
       WHERE r.test_id = ? AND r.status IN ('failed', 'timedOut') AND r.error_message IS NOT NULL
       ORDER BY t.started_at DESC, r.attempt DESC LIMIT 200`,
    )
    .all(testId) as { status: AttemptStatus; error_message: string; error_stack: string | null }[];
  const seen = new Set<string>();
  const out: FailureInput[] = [];
  for (const r of rows) {
    if (seen.has(r.error_message)) continue;
    seen.add(r.error_message);
    out.push({ status: r.status, message: r.error_message, stack: r.error_stack });
    if (out.length === limit) break;
  }
  return out;
}
