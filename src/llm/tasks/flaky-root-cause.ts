// flaky.root-cause (04 §5.1). Fallback: the rule category's fix hint, which flaky already prints.
import { z } from 'zod';
import { fixed } from '../../core/report/format.js';
import type { Tier } from '../../core/risk/types.js';
import { trimStack } from './stack.js';

export const task = 'flaky.root-cause';
export const version = 'v2'; // v2: likely-cause definitions in the system prompt

/**
 * What each likely cause means, quoted in the system prompt (decisions.md "Likely-cause
 * definitions"), the way flaky.categorize quotes CATEGORY_DEFINITIONS.
 */
export const LIKELY_CAUSE_DEFINITIONS = {
  'race-condition':
    'the test acts or asserts before an async step it depends on has finished (a request, a render, a state update), so the result depends on which finishes first.',
  'unstable-locator':
    'the locator does not identify one ready element: strict mode violation (resolved to multiple elements), element not attached, not visible, or another element intercepts pointer events.',
  'test-data-collision':
    'tests share or reuse data: the record already exists, a duplicate key, HTTP 409, or another test changes data this test reads.',
  environment:
    'the machine, browser or CI setup failed: browserType.launch errors, the page, context or browser was closed, out of memory, a missing dependency.',
  'network-dependency':
    'a call to the backend or a third party failed: any net::ERR_ error, a 5xx response (even inside expect()), ECONNRESET, ECONNREFUSED or socket hang up.',
  'animation-or-timing':
    'the test depends on time instead of state: fixed waits, animations or transitions still running, or a timeout too short for a slow but correct step.',
  'order-dependency':
    'the result depends on which tests ran before or alongside it (state, storage or cookies left behind).',
  'app-bug': 'the application itself sometimes behaves wrongly, and the test reports it correctly.',
  unknown: 'the evidence does not point to one cause.',
} as const;
type LikelyCause = keyof typeof LIKELY_CAUSE_DEFINITIONS;

export const schema = z.object({
  likelyCause: z.enum(Object.keys(LIKELY_CAUSE_DEFINITIONS) as [LikelyCause, ...LikelyCause[]]),
  explanation: z.string().max(600),
  suggestedFix: z.string().max(600),
  evidence: z.array(z.string().max(200)).max(5), // quotes from the input that support the claim
  confidence: z.enum(['low', 'medium', 'high']),
});
export type RootCause = z.infer<typeof schema>;

export const system = `You are a senior Playwright test engineer diagnosing flaky end-to-end tests.
Likely causes (pick the one whose definition matches the evidence):
${Object.entries(LIKELY_CAUSE_DEFINITIONS)
  .map(([name, def]) => `- ${name}: ${def}`)
  .join('\n')}
Rules:
- Use ONLY the evidence given. If it is not enough, answer likelyCause "unknown" with confidence "low".
- "evidence" must quote short fragments copied from the input.
- Only mention numbers and tiers that appear in the input; never restate them differently.
- Prefer fixes that follow Playwright best practice: web-first assertions, getByRole/getByTestId locators,
  waiting on state not time, isolated test data, no fixed sleeps.
- Return JSON with: likelyCause, explanation, suggestedFix, evidence, confidence.`;

export interface RootCauseInput {
  testTitle: string;
  file: string;
  tier: Tier | null;
  flakeRate: number;
  flakyRuns: number;
  runs: number;
  category: string;
  p50Ms: number | null;
  p95Ms: number | null;
  errors: { message: string; stack: string | null }[];
  sourceExcerpt: string | null;
}

/** Computed values first, then up to 3 errors, then the source: trimming cuts the source (04 §7.1). */
export function buildUser(input: RootCauseInput): string {
  const errors = input.errors.slice(0, 3).map((e, i) => {
    const stack = trimStack(e.stack);
    return `--- error ${String(i + 1)} ---\n${e.message}${stack === '' ? '' : `\n${stack}`}`;
  });
  return [
    `Test: ${input.testTitle} (${input.file})`,
    `Tier: ${input.tier ?? 'none'}`,
    `Flake rate: ${fixed(input.flakeRate * 100, 1)}% (${String(input.flakyRuns)} of ${String(input.runs)} runs), rule-based category: ${input.category}`,
    input.p50Ms === null || input.p95Ms === null
      ? 'Duration: unknown'
      : `Duration p50=${String(input.p50Ms)}ms p95=${String(input.p95Ms)}ms`,
    'Recent errors:',
    ...errors,
    input.sourceExcerpt === null
      ? 'Test source: not found'
      : `Test source (excerpt):\n\`\`\`ts\n${input.sourceExcerpt}\n\`\`\``,
  ].join('\n');
}
