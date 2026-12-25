import type { Tier } from '../risk/types.js';
import { type Category, categorize, FIX_HINTS, mainCategory } from './categorize.js';
import { detectFlakes } from './detect.js';
import { isSlow, median, percentile } from './durations.js';
import { compareRanked, type FlakeStatus, flakeStatus, wilsonLower } from './rank.js';
import type { FlakyConfig, FlakyInput } from './types.js';

export type FlakyTestReport = {
  testId: string;
  file: string;
  titlePath: string[];
  project: string;
  tier: Tier | null;
  runs: number;
  flakyRuns: number;
  flakeRate: number;
  wilson: number;
  status: FlakeStatus;
  /** 03 §2.4: a P0 test at investigate or above; listed first. */
  escalate: boolean;
  retryFlakes: number;
  commitFlakes: number;
  /** From the failed attempts of the runs counted as flaky; null when there are none. */
  category: Category | null;
  categoryCounts: Partial<Record<Category, number>>;
  fixHint: string | null;
  p50Ms: number | null;
  p95Ms: number | null;
  slow: boolean;
  /** Slow plus a timeout category: a strong flake predictor (03 §2.6). */
  slowTimeout: boolean;
};

export type FlakyReport = {
  escalated: FlakyTestReport[];
  ranked: FlakyTestReport[];
  insufficient: FlakyTestReport[];
  suiteMedianP95Ms: number | null;
  warnings: string[];
};

/** 03 §2.2–2.6 for every test in the window. */
export function analyzeFlakiness(input: FlakyInput, cfg: FlakyConfig, now: Date): FlakyReport {
  const { stats, warnings } = detectFlakes(input, cfg, now);

  const rows = input.tests.map((test) => {
    const s = stats.get(test.id);
    const runs = s?.runs ?? 0;
    const flakyRuns = s?.flakyRuns ?? 0;
    const attempts = s?.attempts ?? [];
    const flakyRunIds = new Set(s?.flakyRunIds);
    const categories = attempts
      .filter((a) => flakyRunIds.has(a.runId) && (a.status === 'failed' || a.status === 'timedOut'))
      .map((a) => categorize(a.errorMessage, a.status));
    const categoryCounts: Partial<Record<Category, number>> = {};
    for (const c of categories) categoryCounts[c] = (categoryCounts[c] ?? 0) + 1;
    const category = mainCategory(categories);
    const durations = attempts.flatMap((a) =>
      a.durationMs === null || a.status === 'skipped' || a.status === 'interrupted'
        ? []
        : [a.durationMs],
    );
    const status = flakeStatus(flakyRuns, runs, cfg);
    return {
      testId: test.id,
      file: test.file,
      titlePath: test.titlePath,
      project: test.project,
      tier: test.tier ?? null,
      runs,
      flakyRuns,
      flakeRate: runs === 0 ? 0 : flakyRuns / runs,
      wilson: wilsonLower(flakyRuns, runs),
      status,
      escalate: test.tier === 'P0' && (status === 'investigate' || status === 'quarantine'),
      retryFlakes: s?.retryFlakes ?? 0,
      commitFlakes: s?.commitFlakes ?? 0,
      category,
      categoryCounts,
      fixHint: category === null ? null : FIX_HINTS[category],
      p50Ms: percentile(durations, 0.5),
      p95Ms: percentile(durations, 0.95),
      slow: false,
      slowTimeout: false,
    };
  });

  // Only tests with enough runs set the suite median and can be slow (decisions.md).
  const sufficient = rows.filter((r) => r.status !== 'insufficient-data');
  const suiteMedianP95Ms = median(sufficient.flatMap((r) => (r.p95Ms === null ? [] : [r.p95Ms])));
  for (const r of sufficient) {
    r.slow = r.p95Ms !== null && isSlow(r.p95Ms, suiteMedianP95Ms);
    r.slowTimeout = r.slow && r.category === 'timeout';
  }

  const sorted = [...rows].sort(compareRanked);
  return {
    escalated: sorted.filter((r) => r.escalate),
    ranked: sorted.filter((r) => !r.escalate && r.status !== 'insufficient-data'),
    insufficient: sorted.filter((r) => r.status === 'insufficient-data'),
    suiteMedianP95Ms,
    warnings,
  };
}
