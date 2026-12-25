// risk.rationale (04 §5.4, decisions.md "risk.rationale"): explains a computed tier; never sets one.
import { z } from 'zod';
import { fixed } from '../../core/report/format.js';
import { DIMENSION_LABEL } from '../../core/report/labels.js';
import type {
  ImpactRatings,
  LikelihoodSignals,
  RiskSettings,
  Tier,
} from '../../core/risk/types.js';

export const task = 'risk.rationale';
// v2: the safety floor in plain words; v3: rating names as in the report ("Data integrity").
export const version = 'v3';

export const schema = z.object({
  rationale: z.string().min(1).max(400),
  questionsForClient: z.array(z.string().min(1).max(200)).max(3),
});
export type Rationale = z.infer<typeof schema>;

export interface RationaleFacts {
  id: string;
  name: string;
  impact: ImpactRatings;
  impactScore: number;
  signals: LikelihoodSignals;
  likelihood: number;
  score: number;
  tier: Tier;
  thresholds: RiskSettings['tierThresholds'];
  /** The safety floor raised the tier from `from` because these dimensions are rated `floor` or more. */
  override: { from: Tier; dimensions: string[]; floor: number } | null;
  coverage: string;
  cadence: string;
}

export const system = [
  'You explain a computed test-risk tier to a QA consultant, in plain English.',
  'Write 2 or 3 sentences on why the feature has its tier: what drives the impact and the likelihood.',
  'Never change the tier or a score, and do not name other features.',
  'Write rating names as given (Data integrity), never in camelCase.',
  'If the safety floor raised the tier, say so: the tier comes from that rule, not from the score. Do not call the score high.',
  'Use only numbers that appear in the facts; you may also leave numbers out.',
  'Then give up to 3 short questions the consultant should ask the client to confirm the impact ratings.',
  'Return JSON with: rationale, questionsForClient.',
].join('\n');

const label = (k: string) => (DIMENSION_LABEL as Record<string, string>)[k] ?? k;
const pairs = (o: object) =>
  Object.entries(o)
    .map(([k, v]) => `${label(k)} ${String(v)}`)
    .join(', ');

function floorLine(f: RationaleFacts): string {
  const o = f.override;
  if (o === null) return 'Safety floor: not applied';
  const rated = o.dimensions.map(label).join(' and ');
  return [
    `Safety floor: the score ${fixed(f.score, 2)} alone gives ${o.from}.`,
    `The tier was raised to ${f.tier} because ${rated} ${o.dimensions.length === 1 ? 'is' : 'are'} rated ${String(o.floor)}`,
    `(Revenue, Data integrity or Regulatory rated ${String(o.floor)} or more means at least P1).`,
    'The score did not change.',
  ].join(' ');
}

export function buildUser(f: RationaleFacts): string {
  const t = f.thresholds;
  return [
    `Feature: ${f.name} (${f.id})`,
    `Impact ratings (1-5): ${pairs(f.impact)}`,
    `Impact score (weighted, 1-5): ${fixed(f.impactScore, 2)}`,
    `Likelihood signals (1-5): ${pairs(f.signals)}`,
    `Likelihood score (weighted, 1-5): ${fixed(f.likelihood, 2)}`,
    `Risk score = impact × likelihood (1-25): ${fixed(f.score, 2)}`,
    `Tier: ${f.tier} (P0 at ${String(t.p0)} or more, P1 at ${String(t.p1)}, P2 at ${String(t.p2)}, else P3)`,
    floorLine(f),
    `Coverage: ${f.coverage}`,
    `Cadence: ${f.cadence}`,
  ].join('\n');
}
