import type {
  ImpactRatings,
  LikelihoodSignals,
  RiskAssessment,
  RiskSettings,
  Tier,
} from '../risk/types.js';
import type { FlakeModel, FlakeRow } from './flake.js';
import { fixed, pct } from './format.js';
import { plainNote, raisedNote, ratedPhrase } from './labels.js';

const TIERS: Tier[] = ['P0', 'P1', 'P2', 'P3'];

// 03 §4.3, verbatim.
// 03 §4.3 in words for the client (Earl, 2026-12-25).
const METRICS = [
  {
    metric: 'Pass rate',
    definition:
      'per run, the share of tests whose last attempt passed (skipped tests left out), averaged over the runs',
  },
  {
    metric: 'Flake rate (suite)',
    definition: 'runs in which a test was flaky, over all test runs',
  },
  {
    metric: 'Fully tested (by tier)',
    definition: 'features in the tier whose every path has tests, over the features in the tier',
  },
  {
    metric: 'Mean time to green',
    definition:
      'average time from the first failing run on main to the next run where everything passes',
  },
];

const GAP_MEANING = { 3: 'some paths have no tests', 5: 'no matching tests' } as const;

export interface AuditInput {
  projectName: string;
  /** ISO UTC; core has no clock. */
  generatedAt: string;
  /** Sorted by tier, then score (as assessProject returns them). */
  assessments: RiskAssessment[];
  featureNames: Record<string, string>;
  settings: RiskSettings & { churnWindowDays: number };
  warnings: { featureId?: string; message: string }[];
  /** Ingested results over flaky.windowDays (03 §4.1 §5); null or absent: nothing ingested. */
  suite?: AuditSuiteInput | null;
}

export interface AuditSuiteInput {
  windowDays: number;
  /** Runs started in the window. */
  runs: number;
  passRate: number | null;
  flake: FlakeModel;
}

export interface AuditModel {
  projectName: string;
  generatedAt: string;
  summary: string[];
  tierTable: {
    featureId: string;
    name: string;
    score: number;
    tier: Tier;
    cadence: string;
    /** "Raised from P3: Data integrity is rated 5." when the minimum tier applied. */
    raised: string | null;
    /** This feature's data notes, in plain words. */
    notes: string[];
  }[];
  /** Risk matrix (03 §4.1 §2): one point per feature, numbered in tier-table order. */
  matrix: {
    n: number;
    featureId: string;
    name: string;
    tier: Tier;
    impact: number;
    likelihood: number;
    /** The 1–5 grid cell, half up (for the Markdown grid). */
    cell: { impact: number; likelihood: number };
  }[];
  coverageByTier: Record<Tier, { covered: number; total: number }>;
  coverageGaps: {
    featureId: string;
    name: string;
    tier: Tier;
    coverageGap: 3 | 5;
    meaning: string;
  }[];
  plan: { featureId: string; name: string; score: number; coverageGap: number }[];
  appendix: {
    impactWeights: ImpactRatings;
    likelihoodWeights: LikelihoodSignals;
    tierThresholds: RiskSettings['tierThresholds'];
    floorP1IfImpact: number;
    churnWindowDays: number;
    metrics: { metric: string; definition: string }[];
    /** Scoring rules in plain words (Earl, 2026-12-25). */
    rules: string[];
  };
  dataNotes: string[];
  /** Section 5; null when nothing is ingested, and the section is left out. */
  suiteHealth: {
    windowDays: number;
    summary: string[];
    /** Escalated P0 tests first, then the ranking; at most 10. */
    top: FlakeRow[];
    slow: FlakeModel['slow'];
  } | null;
  /** Only with `report audit --ai`: without it every report stays as it was (decisions A3). */
  ai?: AuditAi;
}

/** AI text for the audit (03 §4.4, decisions A3–A8). Filled by the CLI; core only renders it. */
export interface AuditAi {
  /** Grounded AI bullets for the section 1 box; empty means no box. */
  summary: string[];
  /** One per P0/P1 feature in tier-table order; computed text is never shown as AI (G2). */
  rationale: {
    featureId: string;
    name: string;
    tier: Tier;
    source: 'ai' | 'computed';
    text: string;
    questions: string[];
  }[];
  /** Appendix line per task with AI text in the report (04 §7.5). */
  used: { task: string; model: string; version: string }[];
}

// Half up, like fixed(); 1–5 even if a value strays outside.
const cell = (v: number) => Math.min(5, Math.max(1, Math.round(v + 1e-9)));

/** Audit report view-model (03 §4.1). Pure: plain data in, plain data out. */
export function buildAuditModel(input: AuditInput): AuditModel {
  const { assessments, settings } = input;
  const name = (id: string) => input.featureNames[id] ?? id;
  const gapOf = (a: RiskAssessment) => a.inputs.signals.coverageGap;
  const inTier = (t: Tier) => assessments.filter((a) => a.tier === t);

  const coverageByTier = Object.fromEntries(
    TIERS.map((t) => [
      t,
      { covered: inTier(t).filter((a) => gapOf(a) === 1).length, total: inTier(t).length },
    ]),
  ) as AuditModel['coverageByTier'];

  const coverageGaps = assessments
    .filter((a) => (a.tier === 'P0' || a.tier === 'P1') && gapOf(a) >= 3)
    .map((a) => {
      const coverageGap = gapOf(a) === 5 ? 5 : 3;
      return {
        featureId: a.featureId,
        name: name(a.featureId),
        tier: a.tier,
        coverageGap,
        meaning: GAP_MEANING[coverageGap],
      } as const;
    });

  // P0 automation order: worst coverage first, then score (decisions.md).
  const plan = inTier('P0')
    .sort((a, b) => gapOf(b) - gapOf(a) || b.score - a.score)
    .map((a) => ({
      featureId: a.featureId,
      name: name(a.featureId),
      score: a.score,
      coverageGap: gapOf(a),
    }));

  return {
    projectName: input.projectName,
    generatedAt: input.generatedAt,
    summary: summary(assessments, coverageByTier, coverageGaps, plan),
    tierTable: assessments.map((a) => ({
      featureId: a.featureId,
      name: name(a.featureId),
      score: a.score,
      tier: a.tier,
      cadence: a.cadence.runs,
      raised: raisedNote(a),
      notes: input.warnings
        .filter((w) => w.featureId === a.featureId)
        .map((w) => plainNote(w.message)),
    })),
    matrix: assessments.map((a, i) => ({
      n: i + 1,
      featureId: a.featureId,
      name: name(a.featureId),
      tier: a.tier,
      impact: a.impact,
      likelihood: a.likelihood,
      cell: { impact: cell(a.impact), likelihood: cell(a.likelihood) },
    })),
    coverageByTier,
    coverageGaps,
    plan,
    appendix: {
      impactWeights: settings.impactWeights,
      likelihoodWeights: settings.likelihoodWeights,
      tierThresholds: settings.tierThresholds,
      floorP1IfImpact: settings.floorP1IfImpact,
      churnWindowDays: settings.churnWindowDays,
      metrics: METRICS,
      rules: [
        'Impact is the weighted sum of the five impact ratings, likelihood the weighted sum of the four likelihood signals (each rated 1 to 5); score = impact × likelihood.',
        `Tiers from the unrounded score: P0 at ${String(settings.tierThresholds.p0)} or more, P1 at ${String(settings.tierThresholds.p1)}, P2 at ${String(settings.tierThresholds.p2)}, otherwise P3.`,
        `Minimum tier: a feature with Revenue, Data integrity or Regulatory rated ${String(settings.floorP1IfImpact)} or more is at least P1, whatever its score.`,
        `Code churn: lines changed in each feature's source files over the last ${String(settings.churnWindowDays)} days of git history.`,
      ],
    },
    dataNotes: input.warnings.map((w) =>
      w.featureId ? `${name(w.featureId)}: ${plainNote(w.message)}` : plainNote(w.message),
    ),
    suiteHealth: suiteHealth(input.suite ?? null),
  };
}

function suiteHealth(s: AuditSuiteInput | null): AuditModel['suiteHealth'] {
  if (s === null) return null;
  return {
    windowDays: s.windowDays,
    summary: [
      `Pass rate ${pct(s.passRate)} over ${String(s.runs)} run${s.runs === 1 ? '' : 's'} in the last ${String(s.windowDays)} days.`,
      ...s.flake.summary,
    ],
    top: [...s.flake.escalations, ...s.flake.ranking].slice(0, 10),
    slow: s.flake.slow,
  };
}

/** Executive summary: at most 5 bullets, from the numbers only (03 §4.1 §1). */
function summary(
  assessments: RiskAssessment[],
  coverage: AuditModel['coverageByTier'],
  gaps: AuditModel['coverageGaps'],
  plan: AuditModel['plan'],
): string[] {
  const n = assessments.length;
  const count = (t: Tier) => coverage[t].total;
  const ids = (list: { featureId: string }[]) => list.map((x) => x.featureId).join(', ');

  const bullets = [
    `${String(n)} feature${n === 1 ? '' : 's'} assessed: ${TIERS.map((t) => `${String(count(t))} ${t}`).join(', ')} (${String(count('P0') + count('P1'))} need PR-level automation).`,
  ];
  if (n > 0) {
    const top = assessments.slice(0, 3).map((a) => {
      const o = a.inputs.overrides[0];
      const floored = o ? `, raised from ${o.from}: ${ratedPhrase(a)}` : '';
      return `${a.featureId} (${a.tier}, ${fixed(a.score, 1)}${floored})`;
    });
    bullets.push(`Top risks: ${top.join(', ')}.`);
  }
  // Plain counts, tiers without features left out (Earl, 2026-12-25).
  const perTier = TIERS.flatMap((t) => {
    const { covered, total } = coverage[t];
    return total === 0 ? [] : [`${t} ${String(covered)} of ${String(total)}`];
  });
  if (perTier.length > 0) bullets.push(`Fully tested: ${perTier.join(', ')}.`);
  bullets.push(
    `P0/P1 coverage gaps: ${gaps.length === 0 ? 'none' : gaps.map((g) => `${g.featureId} (${g.meaning})`).join(', ')}.`,
  );
  if (plan.length > 0) {
    bullets.push(`First 2 weeks: automate P0 features in this order: ${ids(plan)}.`);
  } else if (gaps.length > 0) {
    bullets.push(`First 2 weeks: no P0 features; close the P1 coverage gaps: ${ids(gaps)}.`);
  } else {
    bullets.push('First 2 weeks: no P0 features and no P1 coverage gaps.');
  }
  return bullets.slice(0, 5);
}
