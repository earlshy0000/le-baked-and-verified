// Run metrics shared by the monthly report and the dashboard (03 §4.3; decisions.md M4, M5).
import { type FlakyReport, analyzeFlakiness } from '../flaky/analyze.js';
import type { FlakyConfig, FlakyInput, RunInput } from '../flaky/types.js';

export const MAIN = new Set(['main', 'master']); // M5: no config key for now
const HOUR_MS = 3_600_000;

export type Final = { testId: string; passed: boolean };

/** Final attempt per executed test of each run (M4): highest attempt, skipped/interrupted left out. */
export function finals(data: FlakyInput): Map<string, Final[]> {
  const last = new Map<string, FlakyInput['attempts'][number]>();
  for (const a of data.attempts) {
    const key = `${a.runId}\0${a.testId}`;
    const cur = last.get(key);
    if (cur === undefined || a.attempt > cur.attempt) last.set(key, a);
  }
  const byRun = new Map<string, Final[]>();
  for (const a of last.values()) {
    if (a.status === 'skipped' || a.status === 'interrupted') continue;
    byRun.set(a.runId, [
      ...(byRun.get(a.runId) ?? []),
      { testId: a.testId, passed: a.status === a.expectedStatus },
    ]);
  }
  return byRun;
}

export const at = (iso: string | null | undefined) => (iso == null ? NaN : Date.parse(iso));

export interface WindowMetrics {
  runs: RunInput[];
  /** Mean over runs with an executed test of passed / executed; null without such a run. */
  passRate: number | null;
  /** Σ flakyRuns / Σ runs over the analysed tests; null when nothing was analysed. */
  flakeRate: number | null;
  report: FlakyReport;
}

/** Runs started in [from, to) and their pass and flake rates (03 §4.3). */
export function windowMetrics(
  data: FlakyInput,
  byRun: Map<string, Final[]>,
  config: Omit<FlakyConfig, 'windowDays'>,
  from: string,
  to: string,
): WindowMetrics {
  const runs = data.runs.filter((r) => at(r.startedAt) >= at(from) && at(r.startedAt) < at(to));
  const ids = new Set(runs.map((r) => r.id));
  const slice: FlakyInput = {
    runs,
    tests: data.tests,
    attempts: data.attempts.filter((a) => ids.has(a.runId)),
  };
  // The slice already holds only this window's runs, so the analysis must not cut it again.
  const report = analyzeFlakiness(
    slice,
    { ...config, windowDays: Number.POSITIVE_INFINITY },
    new Date(to),
  );
  const analysed = [...report.escalated, ...report.ranked];
  const totalRuns = analysed.reduce((n, r) => n + r.runs, 0);
  const rates = runs.flatMap((r) => {
    const f = byRun.get(r.id) ?? [];
    return f.length === 0 ? [] : [f.filter((x) => x.passed).length / f.length];
  });
  return {
    runs,
    passRate: rates.length === 0 ? null : rates.reduce((a, b) => a + b, 0) / rates.length,
    flakeRate: totalRuns === 0 ? null : analysed.reduce((n, r) => n + r.flakyRuns, 0) / totalRuns,
    report,
  };
}

/**
 * Red-to-green episodes on main (M5) among runs before `end`: `mean(from, to)` is the mean hours
 * of the episodes that end in [from, to); redSince is the run main is still red since.
 */
export function greenEpisodes(data: FlakyInput, byRun: Map<string, Final[]>, end: string) {
  const main = data.runs
    .filter((r) => r.branch != null && MAIN.has(r.branch) && at(r.startedAt) < at(end))
    .sort((a, b) => at(a.startedAt) - at(b.startedAt));
  const ended: { start: string; end: number; hours: number }[] = [];
  let redSince: string | null = null;
  for (const r of main) {
    const isRed = (byRun.get(r.id) ?? []).some((f) => !f.passed);
    if (isRed && redSince === null) redSince = r.startedAt ?? null;
    else if (!isRed && redSince !== null) {
      ended.push({
        start: redSince,
        end: at(r.startedAt),
        hours: (at(r.startedAt) - at(redSince)) / HOUR_MS,
      });
      redSince = null;
    }
  }
  const mean = (from: string, to: string) => {
    const h = ended.filter((e) => e.end >= at(from) && e.end < at(to)).map((e) => e.hours);
    return h.length === 0 ? null : h.reduce((a, b) => a + b, 0) / h.length;
  };
  const hasBranch = data.runs.some((r) => r.branch != null);
  return { mean, ended, redSince: hasBranch ? redSince : null, hasBranch };
}
