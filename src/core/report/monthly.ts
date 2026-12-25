// Monthly report view-model (03 §4.2, metrics 03 §4.3; decisions.md "Monthly report", M1–M8).
import type { FlakyReport, FlakyTestReport } from '../flaky/analyze.js';
import type { FlakyConfig, FlakyInput } from '../flaky/types.js';
import type { Tier } from '../risk/types.js';
import { hours, pct, signed } from './format.js';
import { at, type Final, finals, greenEpisodes, windowMetrics } from './metrics.js';

export interface MonthlyInput {
  projectName: string;
  /** ISO UTC; core has no clock. */
  generatedAt: string;
  /** YYYY-MM of this month and the one before (M1). */
  month: string;
  previous: string;
  /** The month is still running. */
  toDate: boolean;
  /** ISO boundaries: last month is [prevStart, start), this month [start, end). */
  prevStart: string;
  start: string;
  end: string;
  config: Omit<FlakyConfig, 'windowDays'>;
  /** Every stored run, with the tests' tiers. */
  data: FlakyInput;
  /** Spec files added in git this month with their tier (M6); null when git history is unavailable. */
  addedSpecs: { file: string; tier: Tier | null }[] | null;
  /** P0/P1 coverage gaps from the assessment (M8). */
  gaps: { name: string; tier: Tier; meaning: string }[];
  warnings: { message: string }[];
}

export interface ChangeRow {
  test: string;
  tier: Tier | null;
  /** flaky/runs in that month, or '-' when the test did not run. */
  last: string;
  now: string;
}

export interface MonthlyModel {
  projectName: string;
  generatedAt: string;
  month: string;
  previous: string;
  toDate: boolean;
  summary: { metric: string; now: string; last: string; change: string }[];
  /** Why mean time to green is n/a for both months, or null. */
  timeToGreenNote: string | null;
  /** main has been red since this run (ISO) at the end of the month. */
  openRed: { since: string } | null;
  changes: { new: ChangeRow[]; fixed: ChangeRow[]; still: ChangeRow[]; unclear: ChangeRow[] };
  escalations: { test: string; reason: string }[];
  coverage: { tier: Tier | null; files: string[] }[] | null;
  focus: string[];
  method: string[];
  dataNotes: string[];
}

const TIERS: Tier[] = ['P0', 'P1', 'P2', 'P3'];

interface Month {
  runs: number;
  passRate: number | null;
  flakeRate: number | null;
  report: FlakyReport;
  flaky: FlakyTestReport[];
  meanToGreenH: number | null;
}

function month(input: MonthlyInput, byRun: Map<string, Final[]>, from: string, to: string): Month {
  const m = windowMetrics(input.data, byRun, input.config, from, to);
  const analysed = [...m.report.escalated, ...m.report.ranked];
  return {
    runs: m.runs.length,
    passRate: m.passRate,
    flakeRate: m.flakeRate,
    report: m.report,
    flaky: analysed.filter((r) => r.status === 'investigate' || r.status === 'quarantine'),
    meanToGreenH: null,
  };
}

const label = (r: { file: string; titlePath: string[]; project: string }) =>
  `${r.file} › ${r.titlePath.join(' › ')} [${r.project}]`;

export function buildMonthlyModel(input: MonthlyInput): MonthlyModel {
  const byRun = finals(input.data);
  const now = month(input, byRun, input.start, input.end);
  const last = month(input, byRun, input.prevStart, input.start);
  const ep = greenEpisodes(input.data, byRun, input.end);
  if (ep.hasBranch) {
    now.meanToGreenH = ep.mean(input.start, input.end);
    last.meanToGreenH = ep.mean(input.prevStart, input.start);
  }
  const hadRuns = last.runs > 0;
  const change = (a: number | null, b: number | null, f: (d: number) => string) =>
    !hadRuns || a === null || b === null ? 'n/a' : f(a - b);
  const points = (d: number) => `${signed(d * 100, 1)} points`;

  const summary = [
    {
      metric: 'Runs',
      now: String(now.runs),
      last: String(last.runs),
      change: change(now.runs, last.runs, (d) => (d === 0 ? '0' : signed(d, 0))),
    },
    {
      metric: 'Pass rate',
      now: pct(now.passRate),
      last: pct(last.passRate),
      change: change(now.passRate, last.passRate, points),
    },
    {
      metric: 'Suite flake rate',
      now: pct(now.flakeRate),
      last: pct(last.flakeRate),
      change: change(now.flakeRate, last.flakeRate, points),
    },
    {
      metric: 'Flaky tests',
      now: String(now.flaky.length),
      last: hadRuns ? String(last.flaky.length) : 'n/a',
      change: change(now.flaky.length, last.flaky.length, (d) => (d === 0 ? '0' : signed(d, 0))),
    },
    {
      metric: 'Mean time to green (main)',
      now: hours(now.meanToGreenH),
      last: hours(last.meanToGreenH),
      change: change(now.meanToGreenH, last.meanToGreenH, (d) => `${signed(d, 1)} h`),
    },
  ];

  // M3: new, fixed, still flaky, not enough runs to tell.
  const rowsOf = (r: FlakyReport) =>
    new Map([...r.escalated, ...r.ranked, ...r.insufficient].map((t) => [t.testId, t]));
  const nowRows = rowsOf(now.report);
  const lastRows = rowsOf(last.report);
  const isFlaky = (t: FlakyTestReport | undefined) =>
    t?.status === 'investigate' || t?.status === 'quarantine';
  const ratio = (t: FlakyTestReport | undefined) =>
    t === undefined || t.runs === 0 ? '-' : `${String(t.flakyRuns)}/${String(t.runs)}`;
  const changeRow = (id: string): ChangeRow => {
    const t = nowRows.get(id) ?? lastRows.get(id);
    return {
      test: t ? label(t) : id,
      tier: t?.tier ?? null,
      last: ratio(lastRows.get(id)),
      now: ratio(nowRows.get(id)),
    };
  };
  const changes: MonthlyModel['changes'] = { new: [], fixed: [], still: [], unclear: [] };
  for (const t of input.data.tests) {
    const a = lastRows.get(t.id);
    const b = nowRows.get(t.id);
    if (isFlaky(b)) changes[isFlaky(a) ? 'still' : 'new'].push(changeRow(t.id));
    else if (isFlaky(a))
      changes[b?.status === 'stable' ? 'fixed' : 'unclear'].push(changeRow(t.id));
  }

  // M7: flaky P0s, then P0s whose final attempt failed in their last run this month.
  const escalations = now.report.escalated.map((t) => ({
    test: label(t),
    reason: `flaky this month (${t.status}, ${String(t.flakyRuns)}/${String(t.runs)})`,
  }));
  const monthRuns = input.data.runs
    .filter((r) => at(r.startedAt) >= at(input.start) && at(r.startedAt) < at(input.end))
    .sort((a, b) => at(b.startedAt) - at(a.startedAt));
  for (const t of input.data.tests) {
    if (t.tier !== 'P0' || now.report.escalated.some((e) => e.testId === t.id)) continue;
    const lastRun = monthRuns.find((r) => (byRun.get(r.id) ?? []).some((f) => f.testId === t.id));
    const final = lastRun && byRun.get(lastRun.id)?.find((f) => f.testId === t.id);
    if (final && !final.passed) {
      escalations.push({
        test: label(t),
        reason: 'its final attempt failed in its last run this month',
      });
    }
  }

  const coverage =
    input.addedSpecs === null
      ? null
      : [...TIERS, null].flatMap((tier) => {
          const files =
            input.addedSpecs
              ?.filter((s) => s.tier === tier)
              .map((s) => s.file)
              .sort() ?? [];
          return files.length === 0 ? [] : [{ tier, files }];
        });

  // M8: from the numbers only, at most 5.
  const quarantine = now.flaky.filter((t) => t.status === 'quarantine').map(label);
  const listed = new Set([...escalations.map((e) => e.test), ...quarantine]);
  const focus = [
    ...escalations.map((e) => `Escalated P0: ${e.test}: ${e.reason}.`),
    ...quarantine
      .filter((t) => !escalations.some((e) => e.test === t))
      .map((t) => `Quarantine: ${t}.`),
    ...changes.still.filter((r) => !listed.has(r.test)).map((r) => `Still flaky: ${r.test}.`),
    ...input.gaps.map((g) => `Coverage gap: ${g.name} (${g.tier}): ${g.meaning}.`),
  ].slice(0, 5);

  return {
    projectName: input.projectName,
    generatedAt: input.generatedAt,
    month: input.month,
    previous: input.previous,
    toDate: input.toDate,
    summary,
    timeToGreenNote: ep.hasBranch ? null : 'n/a: the reports carry no branch',
    openRed: ep.redSince === null ? null : { since: ep.redSince },
    changes,
    escalations,
    coverage,
    focus: focus.length === 0 ? ['No open items: keep the cadence.'] : focus,
    method: [
      'Pass rate: per run, final-attempt passed / executed, averaged over runs (03 §4.3). The final attempt is the last retry; passed means it ended as expected (a test.fail() test that fails passes); skipped and interrupted are not executed; a run with nothing executed is left out.',
      'Suite flake rate: Σ flaky runs / Σ runs over the tests with enough runs that month (03 §4.3).',
      `Flaky: investigate or quarantine in that month alone (03 §2.4; fewer than ${String(input.config.minRuns)} runs gives no status). New: flaky now, not last month. Fixed: flaky last month, stable now. Not enough runs: flaky last month, too few runs now.`,
      'Mean time to green: on main or master, from the first red run (a test whose final attempt did not pass) to the next run with none, averaged over the episodes that end in the month (03 §4.3).',
      'Coverage added: spec files added in git during the month (renames excluded), by the highest tier of the features whose test globs match them.',
      'Changes are in percentage points for rates; n/a when last month has no runs.',
    ],
    dataNotes: [...new Set([...input.warnings.map((w) => w.message), ...now.report.warnings])],
  };
}
