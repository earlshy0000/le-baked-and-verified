// report.summary (04 §5.4, decisions A5, A6): executive summary bullets for the audit, from its
// view-model only. The computed bullets always stay; these are added in the AI-assisted box.
import { z } from 'zod';
import { fixed } from '../../core/report/format.js';
import type { AuditModel } from '../../core/report/model.js';
import type { Tier } from '../../core/risk/types.js';

export const task = 'report.summary';
// v2: coverage as "Fully tested ... P0 0 of 1", only listed P0/P1 gaps are critical;
// v3: the override fact in plain words ("Raised from P3: Data integrity is rated 5.").
export const version = 'v3';

export const schema = z.object({
  bullets: z.array(z.string().min(1).max(220)).min(1).max(5),
});
export type Summary = z.infer<typeof schema>;

export interface SummaryFacts {
  features: {
    id: string;
    name: string;
    tier: Tier;
    score: number;
    impact: number;
    likelihood: number;
    override: string | null;
  }[];
  coverageByTier: Record<Tier, { covered: number; total: number }>;
  gaps: { id: string; tier: Tier; meaning: string }[];
  plan: string[];
  computed: string[];
}

/** The facts the model may use: no project name, no source, no paths. */
export function summaryFacts(m: AuditModel): SummaryFacts {
  return {
    features: m.tierTable.map((r, i) => ({
      id: r.featureId,
      name: r.name,
      tier: r.tier,
      score: r.score,
      impact: m.matrix[i]?.impact ?? 0,
      likelihood: m.matrix[i]?.likelihood ?? 0,
      override: r.raised,
    })),
    coverageByTier: m.coverageByTier,
    gaps: m.coverageGaps.map((g) => ({ id: g.featureId, tier: g.tier, meaning: g.meaning })),
    plan: m.plan.map((p) => p.featureId),
    computed: m.summary,
  };
}

export const system = [
  'You write the executive summary of a test-risk audit for a client, in plain English.',
  'Write 3 to 5 short bullets: the biggest risks, the coverage gaps and what to automate first.',
  'Use only the facts given: never change a tier or a score, and use only numbers that appear in the facts.',
  'Only the P0/P1 coverage gaps listed are critical; never call a P2 or P3 feature critical or urgent.',
  'Name features by the names given. Keep each bullet under 200 characters.',
  'Return JSON with: bullets.',
].join('\n');

export function buildUser(f: SummaryFacts): string {
  const coverage = Object.entries(f.coverageByTier)
    .flatMap(([t, c]) => (c.total === 0 ? [] : [`${t} ${String(c.covered)} of ${String(c.total)}`]))
    .join(', ');
  return [
    'Features (highest risk first):',
    ...f.features.map(
      (x) =>
        `- ${x.name} (${x.id}): ${x.tier}, score ${fixed(x.score, 1)}, impact ${fixed(x.impact, 1)}, likelihood ${fixed(x.likelihood, 1)}, override ${x.override ?? 'none'}`,
    ),
    `Fully tested (every path has tests), by tier: ${coverage || 'none'}`,
    `P0/P1 coverage gaps: ${f.gaps.length === 0 ? 'none' : f.gaps.map((g) => `${g.id} (${g.tier}, ${g.meaning})`).join(', ')}`,
    `P0 automation order: ${f.plan.length === 0 ? 'none' : f.plan.join(', ')}`,
    'Computed summary:',
    ...f.computed.map((b) => `- ${b}`),
  ].join('\n');
}
