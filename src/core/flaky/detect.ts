import { type AttemptInput, type FlakyConfig, type FlakyInput } from './types.js';
import { type Outcome, testOutcome } from './outcome.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export type TestFlakeStats = {
  testId: string;
  /** Runs in the window where the test executed (outcome not skipped). */
  runs: number;
  flakyRuns: number;
  retryFlakes: number;
  commitFlakes: number;
  flakyRunIds: string[];
  /** Attempts of the executed runs in the window, in run then attempt order. */
  attempts: AttemptInput[];
};

/**
 * 03 §2.2. A run is flaky for a test when its outcome is flaky (retry flake), or when it failed on a
 * SHA where another run of the test passed (commit flake). Only the failed runs of a commit-flake
 * group count as flaky; the passing ones count in runs only (decisions.md).
 */
export function detectFlakes(
  input: FlakyInput,
  cfg: FlakyConfig,
  now: Date,
): { stats: Map<string, TestFlakeStats>; warnings: string[] } {
  const since = now.getTime() - cfg.windowDays * DAY_MS;
  const undated = input.runs.filter((r) => r.startedAt === null).length;
  const runs = new Map(
    input.runs
      .filter((r) => r.startedAt !== null && Date.parse(r.startedAt) >= since)
      .map((r) => [r.id, r]),
  );

  const byTestRun = new Map<string, Map<string, AttemptInput[]>>();
  for (const a of input.attempts) {
    if (!runs.has(a.runId)) continue;
    const perRun = byTestRun.get(a.testId) ?? new Map<string, AttemptInput[]>();
    perRun.set(a.runId, [...(perRun.get(a.runId) ?? []), a]);
    byTestRun.set(a.testId, perRun);
  }

  const stats = new Map<string, TestFlakeStats>();
  for (const test of input.tests) {
    const executed: { runId: string; outcome: Outcome; attempts: AttemptInput[] }[] = [];
    for (const [runId, attempts] of byTestRun.get(test.id) ?? []) {
      attempts.sort((a, b) => a.attempt - b.attempt);
      const outcome = testOutcome(
        attempts.map((a) => a.status),
        attempts[0]?.expectedStatus ?? 'passed',
      );
      if (outcome !== 'skipped') executed.push({ runId, outcome, attempts });
    }

    const passedOn = new Set<string>();
    for (const e of executed) {
      const sha = runs.get(e.runId)?.commitSha;
      if (sha !== undefined && sha !== 'unknown' && e.outcome !== 'failed') passedOn.add(sha);
    }
    const retry = executed.filter((e) => e.outcome === 'flaky');
    const commit = executed.filter(
      (e) => e.outcome === 'failed' && passedOn.has(runs.get(e.runId)?.commitSha ?? 'unknown'),
    );
    stats.set(test.id, {
      testId: test.id,
      runs: executed.length,
      flakyRuns: retry.length + commit.length,
      retryFlakes: retry.length,
      commitFlakes: commit.length,
      flakyRunIds: [...retry, ...commit].map((e) => e.runId),
      attempts: executed.flatMap((e) => e.attempts),
    });
  }

  const warnings =
    undated === 0
      ? []
      : undated === 1
        ? ['1 run has no start time and is left out of the flaky window']
        : [`${String(undated)} runs have no start time and are left out of the flaky window`];
  return { stats, warnings };
}
