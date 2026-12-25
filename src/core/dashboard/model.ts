// Dashboard view-model (03 §4.5): the four cards per period, from the 03 §4.3 metrics.
import type { Category } from '../flaky/categorize.js';
import type { FlakeStatus } from '../flaky/rank.js';
import { detectFlakes } from '../flaky/detect.js';
import { testOutcome } from '../flaky/outcome.js';
import type { FlakyConfig, FlakyInput } from '../flaky/types.js';
import { explainTest } from './explain.js';
import type { Tier } from '../risk/types.js';
import { hours, pct, signed } from '../report/format.js';
import { at, finals, greenEpisodes, MAIN, windowMetrics } from '../report/metrics.js';

export type PeriodKey = '7d' | '30d' | '90d' | 'all';
export type CardKey = 'passRate' | 'flakeRate' | 'runs' | 'timeToGreen';

export interface Card {
  key: CardKey;
  label: string;
  value: string;
  /** The period of the same length just before; null for "all". */
  previous: string | null;
  change: string | null;
  /** Whether the change is good; null when not judged (runs, n/a, "all"). */
  trend: 'better' | 'worse' | 'same' | null;
  /** One value per bucket of the period, null where there is nothing to show. */
  spark: (number | null)[];
}

/** One test in a period: what a feature or the flake card opens. */
export interface TestRow {
  id: string;
  title: string;
  file: string;
  tier: Tier | null;
  /** Runs in which the test ran (final attempt not skipped). */
  runs: number;
  passed: number;
  passRate: number | null;
  flakyRuns: number;
  flakeRate: number;
  status: FlakeStatus;
  category: Category | null;
  p95Ms: number | null;
  why: string[];
  todo: string[];
  /** The flaky runs, newest first (at most 5), to reproduce one. */
  flakes: { startedAt: string | null; commit: string }[];
  /** The newest flaky run's error, shortened. */
  lastError: string | null;
}

export interface RunRow {
  id: string;
  startedAt: string | null;
  branch: string | null;
  commit: string;
  passed: number;
  executed: number;
  /** Only http(s) links, so a stored value can never run script in the page. */
  ciUrl: string | null;
  /** The commit on GitHub, derived from a GitHub Actions run link. */
  commitUrl: string | null;
  /** The tests that failed or were flaky in this run, failed first. */
  problems: RunProblem[];
}

export interface RunProblem {
  title: string;
  file: string;
  outcome: 'failed' | 'flaky';
  attempts: number;
  /** The first error of the run's attempts, shortened. */
  error: string | null;
}

/** A red-to-green stretch on main; end and hours are null while main is still red. */
export interface Episode {
  start: string;
  end: string | null;
  hours: number | null;
  /** Tests that failed in the run that turned main red. */
  red: string[];
  /** That run's CI job, when known. */
  runUrl: string | null;
}

const webUrl = (u: string | null | undefined) => (u != null && /^https?:\/\//i.test(u) ? u : null);
const GITHUB_RUN = /^(https?:\/\/[^/]+\/[^/]+\/[^/]+)\/actions\/runs\//i;

const short = (e: string | null) =>
  e === null ? null : e.length > 400 ? `${e.slice(0, 400)}…` : e;

export interface DashboardPeriod {
  key: PeriodKey;
  label: string;
  cards: Card[];
  details: { tests: TestRow[]; runs: RunRow[]; runTotal: number; episodes: Episode[] };
}

export interface DashboardProject {
  name: string;
  /** testIds: the tests whose file matches the feature's test globs. */
  features: { id: string; name: string; tier: Tier | null; testIds: string[] }[];
  runCount: number;
  firstRun: string | null;
  periods: DashboardPeriod[];
}

export interface DashboardInput {
  projectName: string;
  /** ISO UTC; core has no clock. Every period ends here. */
  generatedAt: string;
  config: Omit<FlakyConfig, 'windowDays'>;
  /** Every stored run, with the tests' tiers. */
  data: FlakyInput;
  features: DashboardProject['features'];
}

const DAY_MS = 86_400_000;
const MAX_POINTS = 90;
// shortcut: the page lists the 50 newest runs of a period; paginate if people need more.
const MAX_RUNS = 50;
const PERIODS: { key: PeriodKey; days: number | null }[] = [
  { key: '7d', days: 7 },
  { key: '30d', days: 30 },
  { key: '90d', days: 90 },
  { key: 'all', days: null },
];

type Values = Record<CardKey, number | null>;
const iso = (ms: number) => new Date(ms).toISOString();

export function buildDashboardProject(input: DashboardInput): DashboardProject {
  const byRun = finals(input.data);
  const end = at(input.generatedAt);
  const started = input.data.runs.map((r) => at(r.startedAt)).filter((t) => t < end);
  const first = started.length === 0 ? null : Math.min(...started);
  const ep = greenEpisodes(input.data, byRun, input.generatedAt);
  const testById = new Map(input.data.tests.map((t) => [t.id, t]));
  const attemptsOf = new Map<string, FlakyInput['attempts']>();
  for (const a of input.data.attempts) {
    const k = `${a.runId}\0${a.testId}`;
    attemptsOf.set(k, [...(attemptsOf.get(k) ?? []), a]);
  }
  const problems = new Map<string, RunProblem[]>();
  for (const [k, list] of attemptsOf) {
    const [runId = '', testId = ''] = k.split('\0');
    list.sort((a, b) => a.attempt - b.attempt);
    const outcome = testOutcome(
      list.map((a) => a.status),
      list[0]?.expectedStatus ?? 'passed',
    );
    if (outcome !== 'failed' && outcome !== 'flaky') continue;
    const t = testById.get(testId);
    problems.set(runId, [
      ...(problems.get(runId) ?? []),
      {
        title: t ? t.titlePath.join(' › ') : testId,
        file: t?.file ?? '',
        outcome,
        attempts: list.length,
        error: short(list.find((a) => a.errorMessage !== null)?.errorMessage ?? null),
      },
    ]);
  }
  for (const list of problems.values()) {
    list.sort((a, b) =>
      a.outcome === b.outcome ? a.title.localeCompare(b.title) : a.outcome === 'failed' ? -1 : 1,
    );
  }
  const mainRunAt = new Map(
    input.data.runs
      .filter((r) => r.branch != null && MAIN.has(r.branch))
      .map((r) => [r.startedAt, r]),
  );
  const redAt = (start: string) =>
    (problems.get(mainRunAt.get(start)?.id ?? '') ?? [])
      .filter((p) => p.outcome === 'failed')
      .map((p) => p.title);

  const measure = (from: number, to: number, trendFlake: boolean): Values => {
    const m = windowMetrics(input.data, byRun, input.config, iso(from), iso(to));
    const rows = [...m.report.escalated, ...m.report.ranked, ...m.report.insufficient];
    const runs = rows.reduce((n, r) => n + r.runs, 0);
    return {
      passRate: m.passRate,
      // Card: the report definition (tests with minRuns). Sparkline bucket: every test counts.
      flakeRate: trendFlake
        ? runs === 0
          ? null
          : rows.reduce((n, r) => n + r.flakyRuns, 0) / runs
        : m.flakeRate,
      runs: m.runs.length,
      timeToGreen: ep.hasBranch ? ep.mean(iso(from), iso(to)) : null,
    };
  };

  const periods = PERIODS.map(({ key, days }): DashboardPeriod => {
    const from = days === null ? (first ?? end) : end - days * DAY_MS;
    const now = measure(from, end, false);
    const before = days === null ? null : measure(from - days * DAY_MS, from, false);
    const points =
      days ?? (first === null ? 0 : Math.min(MAX_POINTS, Math.ceil((end - from) / DAY_MS)));
    const width = (end - from) / Math.max(points, 1);
    const buckets = Array.from({ length: points }, (_, i) =>
      measure(from + i * width, i === points - 1 ? end : from + (i + 1) * width, true),
    );
    const card = (
      k: CardKey,
      label: string,
      show: (v: number | null) => string,
      diff: (d: number) => string,
      higherIsBetter: boolean | null,
    ): Card => {
      const a = now[k];
      const b = before?.[k] ?? null;
      // No runs before: nothing to compare with, as in the monthly report.
      const d = a === null || b === null || before?.runs === 0 ? null : a - b;
      return {
        key: k,
        label,
        value: show(a),
        previous: before === null ? null : show(b),
        change: before === null ? null : d === null ? 'n/a' : diff(d),
        trend:
          d === null || higherIsBetter === null
            ? null
            : Math.abs(d) < 1e-9
              ? 'same'
              : d > 0 === higherIsBetter
                ? 'better'
                : 'worse',
        spark: buckets.map((v) => v[k]),
      };
    };
    const m = windowMetrics(input.data, byRun, input.config, iso(from), iso(end));
    const finalsOf = m.runs.flatMap((r) => byRun.get(r.id) ?? []);
    const ids = new Set(m.runs.map((r) => r.id));
    const slice = {
      ...input.data,
      attempts: input.data.attempts.filter((a) => ids.has(a.runId)),
      runs: m.runs,
    };
    const { stats } = detectFlakes(
      slice,
      { ...input.config, windowDays: Number.POSITIVE_INFINITY },
      new Date(end),
    );
    const runById = new Map(m.runs.map((r) => [r.id, r]));
    const tests = [...m.report.escalated, ...m.report.ranked, ...m.report.insufficient]
      .map((r): TestRow => {
        const mine = finalsOf.filter((f) => f.testId === r.testId);
        const passed = mine.filter((f) => f.passed).length;
        const s = stats.get(r.testId);
        const flakyRuns = (s?.flakyRunIds ?? [])
          .map((id) => runById.get(id))
          .filter((x) => x !== undefined)
          .sort((a, b) => at(b.startedAt) - at(a.startedAt));
        const newest = flakyRuns[0];
        const err = newest
          ? (s?.attempts.find((a) => a.runId === newest.id && a.errorMessage !== null)
              ?.errorMessage ?? null)
          : null;
        return {
          id: r.testId,
          title: r.titlePath.join(' › '),
          file: r.file,
          tier: r.tier,
          runs: mine.length,
          passed,
          passRate: mine.length === 0 ? null : passed / mine.length,
          flakyRuns: r.flakyRuns,
          flakeRate: r.flakeRate,
          status: r.status,
          category: r.category,
          p95Ms: r.p95Ms,
          ...explainTest(
            {
              runs: mine.length,
              passed,
              retryFlakes: r.retryFlakes,
              commitFlakes: r.commitFlakes,
              status: r.status,
              escalate: r.escalate,
              tier: r.tier,
              category: r.category,
              slow: r.slow,
              slowTimeout: r.slowTimeout,
              p95Ms: r.p95Ms,
              suiteMedianP95Ms: m.report.suiteMedianP95Ms,
            },
            input.config,
          ),
          flakes: flakyRuns
            .slice(0, 5)
            .map((x) => ({ startedAt: x.startedAt, commit: x.commitSha.slice(0, 7) })),
          lastError: short(err),
        };
      })
      .filter((t) => t.runs > 0)
      .sort(
        (a, b) =>
          b.flakeRate - a.flakeRate ||
          (a.passRate ?? 1) - (b.passRate ?? 1) ||
          a.title.localeCompare(b.title),
      );
    const runs = [...m.runs]
      .sort((a, b) => at(b.startedAt) - at(a.startedAt))
      .map((r): RunRow => {
        const f = byRun.get(r.id) ?? [];
        return {
          id: r.id,
          startedAt: r.startedAt,
          branch: r.branch ?? null,
          commit: r.commitSha.slice(0, 7),
          passed: f.filter((x) => x.passed).length,
          executed: f.length,
          ciUrl: webUrl(r.ciUrl),
          commitUrl: (() => {
            const base = GITHUB_RUN.exec(webUrl(r.ciUrl) ?? '')?.[1];
            return base && r.commitSha !== 'unknown' ? `${base}/commit/${r.commitSha}` : null;
          })(),
          problems: problems.get(r.id) ?? [],
        };
      });
    const episodes: Episode[] = [
      ...(ep.redSince !== null && at(ep.redSince) >= from
        ? [
            {
              start: ep.redSince,
              end: null,
              hours: null,
              red: redAt(ep.redSince),
              runUrl: webUrl(mainRunAt.get(ep.redSince)?.ciUrl),
            },
          ]
        : []),
      ...ep.ended
        .filter((e) => e.end >= from && e.end < end)
        .reverse()
        .map((e) => ({
          start: e.start,
          end: iso(e.end),
          hours: e.hours,
          red: redAt(e.start),
          runUrl: webUrl(mainRunAt.get(e.start)?.ciUrl),
        })),
    ];
    const points1 = (d: number) => `${signed(d * 100, 1)} points`;
    return {
      key,
      label:
        days !== null
          ? `vs previous ${String(days)} days`
          : first === null
            ? 'no runs yet'
            : 'since the first run',
      details: { tests, runs: runs.slice(0, MAX_RUNS), runTotal: runs.length, episodes },
      cards: [
        card('passRate', 'Pass rate', pct, points1, true),
        card('flakeRate', 'Flake rate', pct, points1, false),
        card(
          'runs',
          'Runs',
          (v) => String(v ?? 0),
          (d) => (d === 0 ? '0' : signed(d, 0)),
          null,
        ),
        card('timeToGreen', 'Mean time to green', hours, (d) => `${signed(d, 1)} h`, false),
      ],
    };
  });

  return {
    name: input.projectName,
    features: input.features,
    runCount: started.length,
    firstRun: first === null ? null : iso(first),
    periods,
  };
}
