import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { BakeVerifyError } from '../errors.js';

// 03 §1.6: ratings are integers 1–5; weights sum to 1.0 (±0.001).
const Rating = z.number().int().min(1).max(5);
const Weight = z.number().min(0).max(1);
const PositiveInt = z.number().int().positive();
const Rate = z.number().min(0).max(1);
const Tier = z.enum(['P0', 'P1', 'P2', 'P3']);
const NonEmpty = z.string().min(1);
const Globs = z.array(NonEmpty);

const sumsToOne = (weights: Record<string, number>): boolean =>
  Math.abs(Object.values(weights).reduce((a, b) => a + b, 0) - 1) <= 0.001;
const SUM_MESSAGE = 'weights must sum to 1.0 (±0.001)';

// Ollama has no authentication, so it must only be reached on this machine (04 §2).
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
export const isLocalhost = (url: string): boolean => {
  if (!URL.canParse(url)) return false; // z.url() reports it; refine still runs
  const u = new URL(url);
  return (
    (u.protocol === 'http:' || u.protocol === 'https:') &&
    u.username === '' &&
    LOCAL_HOSTS.has(u.hostname)
  );
};
export const LOCALHOST_MESSAGE =
  'llm.host must be on this machine (127.0.0.1, localhost or [::1]): Ollama has no authentication, so never point it at another host';

/** bake-verify.config.yaml (02 §4). */
export const ConfigSchema = z.strictObject({
  project: z.strictObject({
    name: NonEmpty,
    repoPath: NonEmpty,
    testDir: NonEmpty,
    pageObjectDir: NonEmpty,
    redactDomains: z.array(NonEmpty).optional(), // 04 §6
  }),
  db: NonEmpty.optional(), // default ./.bake-verify/<project>.sqlite (adapters/db.ts)
  risk: z.strictObject({
    impactWeights: z
      .strictObject({
        revenue: Weight,
        usersAffected: Weight,
        dataIntegrity: Weight,
        regulatory: Weight,
        reputation: Weight,
      })
      .refine(sumsToOne, SUM_MESSAGE),
    likelihoodWeights: z
      .strictObject({
        churn: Weight,
        defectHistory: Weight,
        complexity: Weight,
        coverageGap: Weight,
      })
      .refine(sumsToOne, SUM_MESSAGE),
    churnWindowDays: PositiveInt,
    tierThresholds: z
      .strictObject({ p0: z.number(), p1: z.number(), p2: z.number() })
      .refine(({ p0, p1, p2 }) => p0 > p1 && p1 > p2, 'tierThresholds must be p0 > p1 > p2'),
    floorP1IfImpact: Rating,
  }),
  features: z.strictObject({ file: NonEmpty }),
  flaky: z.strictObject({
    windowDays: PositiveInt,
    minRuns: PositiveInt,
    investigateRate: Rate,
    quarantineRate: Rate,
  }),
  select: z.strictObject({
    alwaysInclude: z.array(Tier),
    mappings: z.array(z.strictObject({ glob: NonEmpty, features: z.array(NonEmpty).min(1) })),
    fallbackOnUnknown: Tier,
    // Spec files, relative to testDir; default Playwright's testMatch (decisions.md "Import graph").
    testMatch: Globs.min(1).optional(),
  }),
  llm: z.strictObject({
    enabled: z.boolean(),
    provider: z.literal('ollama'),
    host: z.url().refine(isLocalhost, LOCALHOST_MESSAGE),
    model: NonEmpty,
    fallbackModel: NonEmpty.optional(), // ignored, with a warning: v0.1.0 init wrote it
    temperature: z.number().min(0),
    numCtx: PositiveInt.default(8192),
    timeoutMs: PositiveInt,
    loadTimeoutMs: PositiveInt.default(180_000), // first request loads the model (decisions.md)
    keepAlive: NonEmpty,
    maxConcurrency: PositiveInt,
    cache: z.boolean(),
    // Redaction is always on (decisions.md); older configs may still say `redact: true`.
    redact: z.literal(true, 'redaction cannot be turned off: remove llm.redact').optional(),
  }),
});

/** A features.yaml path: a bare route, or a route with its own (optional) test globs. */
const FeaturePathSchema = z.union([
  NonEmpty,
  z.strictObject({ path: NonEmpty, tests: Globs.optional() }),
]);

const FeatureSchema = z.strictObject({
  id: NonEmpty,
  name: NonEmpty,
  /** What the feature does, for `assess --ai --suggest` (decisions A7); redacted like any prompt. */
  description: z.string().min(1).max(500).optional(),
  paths: z.array(FeaturePathSchema),
  impact: z.strictObject({
    revenue: Rating,
    usersAffected: Rating,
    dataIntegrity: Rating,
    regulatory: Rating,
    reputation: Rating,
  }),
  complexity: Rating,
  defectsLast90d: z.number().int().min(0),
  tests: Globs.optional(),
  tags: z.array(NonEmpty).default([]),
});

/** features.yaml (02 §5). */
export const FeaturesSchema = z
  .strictObject({ features: z.array(FeatureSchema) })
  .superRefine(({ features }, ctx) => {
    const seen = new Set<string>();
    features.forEach((f, i) => {
      if (seen.has(f.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `duplicate feature id "${f.id}"`,
          path: ['features', i, 'id'],
        });
      }
      seen.add(f.id);
    });
  });

export type Config = z.infer<typeof ConfigSchema>;
export type FeatureInventory = z.infer<typeof FeaturesSchema>;
export type Feature = FeatureInventory['features'][number];
export type FeaturePath = Feature['paths'][number];

function parseWith<S extends z.ZodType>(schema: S, text: string, source: string): z.infer<S> {
  let data: unknown;
  try {
    data = parseYaml(text);
  } catch (err) {
    throw new BakeVerifyError(
      `Invalid YAML in ${source}: ${(err as Error).message}`,
      'Fix the YAML syntax at the line shown.',
    );
  }
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new BakeVerifyError(
      `Invalid ${source}:\n${z.prettifyError(result.error)}`,
      'Fix the fields listed above. `bake-verify init` writes a valid template.',
    );
  }
  return result.data;
}

export function parseConfig(text: string, source: string): Config {
  return parseWith(ConfigSchema, text, source);
}

export function parseFeatures(text: string, source: string): FeatureInventory {
  return parseWith(FeaturesSchema, text, source);
}

/** 03 §1.6: unknown feature ids in select.mappings are a config error. */
export function checkMappings(config: Config, inventory: FeatureInventory): void {
  const known = new Set(inventory.features.map((f) => f.id));
  const unknown = [
    ...new Set(config.select.mappings.flatMap((m) => m.features).filter((id) => !known.has(id))),
  ];
  if (unknown.length > 0) {
    throw new BakeVerifyError(
      `Unknown feature ids in select.mappings: ${unknown.join(', ')}`,
      `Add them to ${config.features.file} or fix the mappings in the config.`,
    );
  }
}
