// Flake report view-model (03 §4 "Flake report sections"): what 03 §2.2–2.6 compute, for people.
import type { FlakyReport, FlakyTestReport } from '../flaky/analyze.js';
import type { Category } from '../flaky/categorize.js';
import type { Tier } from '../risk/types.js';
import { fixed } from './format.js';

export interface FlakeInput {
  projectName: string;
  /** ISO UTC; core has no clock. */
  generatedAt: string;
  windowDays: number;
  config: { minRuns: number; investigateRate: number; quarantineRate: number };
  report: FlakyReport;
  warnings: { message: string }[];
}

export interface FlakeRow {
  rank: number | null;
  status: 'investigate' | 'quarantine';
  tier: Tier | null;
  flaky: string;
  rate: string;
  wilson: string;
  category: Category | null;
  p95: string | null;
  slow: boolean;
  test: string;
  action: string;
}

export interface FlakeModel {
  projectName: string;
  generatedAt: string;
  windowDays: number;
  summary: string[];
  /** Σ flakyRuns / Σ runs over the analysed tests (03 §4.3); null with no runs. */
  suiteFlakeRate: number | null;
  counts: {
    escalated: number;
    quarantine: number;
    investigate: number;
    stable: number;
    insufficient: number;
  };
  escalations: FlakeRow[];
  ranking: FlakeRow[];
  categories: { category: Category; tests: number; hint: string | null }[];
  slow: { test: string; p95: string; timeout: boolean }[];
  insufficient: { test: string; runs: number }[];
  method: {
    wilson: string;
    thresholds: string;
    minRuns: number;
    windowDays: number;
    slowRule: string;
    flakeRate: string;
  };
  dataNotes: string[];
}

// 03 §2.4, "Action in report".
const QUARANTINE =
  'Quarantine (test.fixme or a tag-based quarantine project) and open a fix ticket.';
const INVESTIGATE = 'Open a ticket with the category and the failing runs as evidence.';

const label = (r: FlakyTestReport) => `${r.file} › ${r.titlePath.join(' › ')} [${r.project}]`;
const seconds = (ms: number) => `${fixed(ms / 1000, 1)}s`;
const plural = (n: number, word: string) => `${String(n)} ${word}${n === 1 ? '' : 's'}`;

function row(r: FlakyTestReport, rank: number | null): FlakeRow {
  const status = r.status === 'quarantine' ? 'quarantine' : 'investigate';
  const action = status === 'quarantine' ? QUARANTINE : INVESTIGATE;
  return {
    rank,
    status,
    tier: r.tier,
    flaky: `${String(r.flakyRuns)}/${String(r.runs)}`,
    rate: `${fixed(r.flakeRate * 100, 1)}%`,
    wilson: fixed(r.wilson, 3),
    category: r.category,
    p95: r.p95Ms === null ? null : seconds(r.p95Ms),
    slow: r.slow,
    test: label(r),
    action: rank === null ? `Escalate: a flaky P0 erodes trust in the gate. ${action}` : action,
  };
}

export function buildFlakeModel(input: FlakeInput): FlakeModel {
  const { report, config } = input;
  const analysed = [...report.escalated, ...report.ranked];
  const runs = analysed.reduce((n, r) => n + r.runs, 0);
  const flakyRuns = analysed.reduce((n, r) => n + r.flakyRuns, 0);
  const suiteFlakeRate = runs === 0 ? null : flakyRuns / runs;
  const shown = report.ranked.filter(
    (r) => r.status === 'quarantine' || r.status === 'investigate',
  );
  const all = [...report.escalated, ...report.ranked];
  const count = (s: string) => all.filter((r) => r.status === s).length;
  const counts = {
    escalated: report.escalated.length,
    quarantine: count('quarantine'),
    investigate: count('investigate'),
    stable: count('stable'),
    insufficient: report.insufficient.length,
  };

  const categories: FlakeModel['categories'] = [];
  for (const r of [...report.escalated, ...shown]) {
    if (r.category === null) continue;
    const c = categories.find((x) => x.category === r.category);
    if (c) c.tests++;
    else categories.push({ category: r.category, tests: 1, hint: r.fixHint });
  }

  const n = analysed.length;
  const summary = [
    `${plural(n, 'test')} analysed over the last ${String(input.windowDays)} days (${String(runs)} runs)${
      counts.insufficient > 0
        ? `; ${String(counts.insufficient)} more ${counts.insufficient === 1 ? 'has' : 'have'} fewer than ${String(config.minRuns)} runs`
        : ''
    }.`,
    suiteFlakeRate === null
      ? 'Suite flake rate n/a (no runs).'
      : `Suite flake rate ${fixed(suiteFlakeRate * 100, 1)}% (${String(flakyRuns)} flaky of ${String(runs)} test runs).`,
  ];
  if (n > 0) {
    summary.push(
      `${String(counts.quarantine)} to quarantine, ${String(counts.investigate)} to investigate, ${String(counts.stable)} stable.`,
    );
  }
  if (counts.escalated > 0) {
    summary.push(
      `${plural(counts.escalated, 'flaky P0 test')} escalated: ${report.escalated.map((r) => r.titlePath.join(' › ')).join(', ')}.`,
    );
  }

  return {
    projectName: input.projectName,
    generatedAt: input.generatedAt,
    windowDays: input.windowDays,
    summary,
    suiteFlakeRate,
    counts,
    escalations: report.escalated.map((r) => row(r, null)),
    ranking: shown.map((r, i) => row(r, i + 1)),
    categories,
    slow: all
      .filter((r) => r.slow && r.p95Ms !== null)
      .map((r) => ({ test: label(r), p95: seconds(r.p95Ms ?? 0), timeout: r.slowTimeout })),
    insufficient: report.insufficient.map((r) => ({ test: label(r), runs: r.runs })),
    method: {
      wilson:
        'Ranked by the lower bound of the Wilson score interval (z = 1.96) of flaky runs / runs, so small samples do not rank high.',
      thresholds: `stable below ${fixed(config.investigateRate * 100, 0)}%, investigate from ${fixed(config.investigateRate * 100, 0)}%, quarantine from ${fixed(config.quarantineRate * 100, 0)}%; a P0 test at investigate or above is escalated.`,
      minRuns: config.minRuns,
      windowDays: input.windowDays,
      slowRule: `p95 above 3 × the suite median p95 (${
        report.suiteMedianP95Ms === null ? 'n/a: no durations' : seconds(report.suiteMedianP95Ms)
      })`,
      flakeRate: 'Flake rate (suite): Σ flakyRuns / Σ runs across all tests (03 §4.3).',
    },
    // flakyProject's warnings already hold the report's; each note once.
    dataNotes: [...new Set([...input.warnings.map((w) => w.message), ...report.warnings])],
  };
}
