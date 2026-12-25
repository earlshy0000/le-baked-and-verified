// Labeled eval cases (04 §9): one JSON object per line, validated with zod.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z, type ZodType } from 'zod';
import { type Category, CATEGORY_DEFINITIONS } from '../../src/core/flaky/categorize.js';
import { schema as rootCauseSchema } from '../../src/llm/tasks/flaky-root-cause.js';

export const CASE_FILES = {
  'flaky.categorize': fileURLToPath(new URL('categorize.jsonl', import.meta.url)),
  'flaky.root-cause': fileURLToPath(new URL('root-cause.jsonl', import.meta.url)),
  'risk.rationale': fileURLToPath(new URL('rationale.jsonl', import.meta.url)),
  'report.summary': fileURLToPath(new URL('summary.jsonl', import.meta.url)),
  'risk.suggest-impact': fileURLToPath(new URL('suggest.jsonl', import.meta.url)),
} as const;
export type EvalTask = keyof typeof CASE_FILES;

export const categorizeCase = z.strictObject({
  error: z.string().min(1),
  expected: z.enum(Object.keys(CATEGORY_DEFINITIONS) as [Category, ...Category[]]),
});
export type CategorizeCase = z.infer<typeof categorizeCase>;

const error = z.strictObject({ message: z.string().min(1), stack: z.string().nullable() });
export const rootCauseCase = z.strictObject({
  input: z.strictObject({
    testTitle: z.string().min(1),
    file: z.string().min(1),
    tier: z.enum(['P0', 'P1', 'P2', 'P3']).nullable(),
    flakeRate: z.number().min(0).max(1),
    flakyRuns: z.int().min(0),
    runs: z.int().min(1),
    category: z.string().min(1),
    p50Ms: z.number().nullable(),
    p95Ms: z.number().nullable(),
    errors: z.array(error).min(1).max(3),
    sourceExcerpt: z.string().nullable(),
  }),
  expectedCause: rootCauseSchema.shape.likelyCause,
});
export type RootCauseCase = z.infer<typeof rootCauseCase>;

const rating = z.int().min(1).max(5);
const tier = z.enum(['P0', 'P1', 'P2', 'P3']);
export const rationaleCase = z.strictObject({
  facts: z.strictObject({
    id: z.string().min(1),
    name: z.string().min(1),
    impact: z.strictObject({
      revenue: rating,
      usersAffected: rating,
      dataIntegrity: rating,
      regulatory: rating,
      reputation: rating,
    }),
    impactScore: z.number(),
    signals: z.strictObject({
      churn: rating,
      defectHistory: rating,
      complexity: rating,
      coverageGap: rating,
    }),
    likelihood: z.number(),
    score: z.number(),
    tier,
    thresholds: z.strictObject({ p0: z.number(), p1: z.number(), p2: z.number() }),
    override: z
      .strictObject({ from: tier, dimensions: z.array(z.string()).min(1), floor: rating })
      .nullable(),
    coverage: z.string().min(1),
    cadence: z.string().min(1),
  }),
  /** The other features' names and ids: the answer must not mention them. */
  otherNames: z.array(z.string()),
});
export type RationaleCase = z.infer<typeof rationaleCase>;

const coverage = z.strictObject({ covered: z.int().min(0), total: z.int().min(0) });
export const summaryCase = z.strictObject({
  facts: z.strictObject({
    features: z
      .array(
        z.strictObject({
          id: z.string().min(1),
          name: z.string().min(1),
          tier,
          score: z.number(),
          impact: z.number(),
          likelihood: z.number(),
          override: z.string().nullable(),
        }),
      )
      .min(1),
    coverageByTier: z.strictObject({ P0: coverage, P1: coverage, P2: coverage, P3: coverage }),
    gaps: z.array(z.strictObject({ id: z.string().min(1), tier, meaning: z.string().min(1) })),
    plan: z.array(z.string().min(1)),
    computed: z.array(z.string().min(1)).min(1),
  }),
});
export type SummaryCase = z.infer<typeof summaryCase>;

export const suggestCase = z.strictObject({
  facts: z.strictObject({
    id: z.string().min(1),
    name: z.string().min(1),
    description: z.string().min(1).max(500).nullable(),
    paths: z.array(z.string().min(1)),
  }),
});
export type SuggestCase = z.infer<typeof suggestCase>;

/** Every line must parse; an error names file and line. */
export function loadCases<T>(file: string, schema: ZodType<T>): T[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => line.trim() !== '')
    .map(({ line, n }) => {
      let json: unknown;
      try {
        json = JSON.parse(line);
      } catch (err) {
        throw new Error(`${basename(file)}:${String(n)}: ${(err as Error).message}`, {
          cause: err,
        });
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success)
        throw new Error(`${basename(file)}:${String(n)}: ${z.prettifyError(parsed.error)}`);
      return parsed.data;
    });
}
