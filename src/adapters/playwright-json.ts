import { posix } from 'node:path';
import { z } from 'zod';
import { ATTEMPT_STATUSES, testOutcome } from '../core/flaky/outcome.js';
import { BakeVerifyError } from '../errors.js';
import {
  ciContext,
  clean,
  issuePath,
  normalizeTestDir,
  type ParsedOutcome,
  type ParsedReport,
  type ParsedResult,
  type ParsedTestCase,
  type ParseOptions,
  sha16,
  testId,
  toPosix,
} from './results.js';

export type { ParsedReport, ParseOptions } from './results.js';

// Only the fields we read; z.object drops the rest, so newer Playwright fields don't break us.
const Status = z.enum(ATTEMPT_STATUSES);
const ResultSchema = z.object({
  retry: z.int().nonnegative(),
  status: Status,
  duration: z.number(),
  error: z.object({ message: z.string().optional(), stack: z.string().optional() }).optional(),
});
const TestSchema = z.object({
  projectName: z.string(),
  expectedStatus: Status,
  annotations: z.array(z.object({ type: z.string(), description: z.string().optional() })),
  status: z.enum(['expected', 'unexpected', 'flaky', 'skipped']),
  results: z.array(ResultSchema),
});
const SpecSchema = z.object({
  title: z.string(),
  file: z.string(),
  tags: z.array(z.string()),
  tests: z.array(TestSchema),
});
const SuiteSchema = z.object({
  title: z.string(),
  specs: z.array(SpecSchema),
  get suites() {
    return z.array(SuiteSchema).optional();
  },
});
const ReportSchema = z.object({
  config: z.object({
    rootDir: z.string(),
    metadata: z
      .object({
        gitCommit: z
          .object({ hash: z.string().optional(), branch: z.string().optional() })
          .optional(),
      })
      .optional(),
  }),
  suites: z.array(SuiteSchema),
  stats: z.object({ startTime: z.iso.datetime() }).optional(),
});
type Suite = z.infer<typeof SuiteSchema>;

function parseReport(text: string) {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new BakeVerifyError(
      `Playwright report is not valid JSON: ${(e as Error).message}`,
      "Pass the file written by Playwright's json reporter.",
    );
  }
  const parsed = ReportSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new BakeVerifyError(
      `Playwright report has an unexpected shape at ${issuePath(issue?.path)}: ${issue?.message ?? 'invalid'}`,
      "Pass the file written by Playwright's json reporter (1.x).",
    );
  }
  return parsed.data;
}

/** Parse a Playwright JSON reporter file into test_case / test_run / test_result rows (03 §2.1). */
export function parsePlaywrightJson(text: string, opts: ParseOptions = {}): ParsedReport {
  const report = parseReport(text);
  const warnings: string[] = [];

  const testDir = normalizeTestDir(opts.testDir);
  const rootDir = toPosix(report.config.rootDir).replace(/\/$/, '');
  if (testDir !== '.' && !`/${rootDir}`.endsWith(`/${testDir}`)) {
    warnings.push(
      `report rootDir ${report.config.rootDir} does not end with testDir "${testDir}"; test file paths may not be repo-relative`,
    );
  }

  const run = {
    id: sha16(text),
    source: 'playwright-json' as const,
    ...ciContext(opts, report.config.metadata?.gitCommit),
    startedAt: report.stats?.startTime ?? null,
  };

  const cases: ParsedTestCase[] = [];
  const results: ParsedResult[] = [];
  const outcomes: ParsedOutcome[] = [];
  const seen = new Set<string>();

  // The top-level suites are files; their titles are not part of titlePath.
  const walk = (suite: Suite, describes: string[]) => {
    for (const spec of suite.specs) {
      const file = posix.join(testDir, toPosix(spec.file));
      const titlePath = [...describes, spec.title];
      for (const test of spec.tests) {
        const id = testId(file, titlePath, test.projectName);
        // One run has each (file, titlePath, project) once; only --repeat-each repeats it.
        if (seen.has(id)) {
          throw new BakeVerifyError(
            `${file} > ${titlePath.join(' > ')} [${test.projectName}] appears more than once`,
            'Re-run Playwright without --repeat-each; it is not supported.',
          );
        }
        seen.add(id);
        for (const r of test.results) {
          results.push({
            runId: run.id,
            testId: id,
            attempt: r.retry,
            status: r.status,
            durationMs: r.duration < 0 ? null : Math.round(r.duration),
            errorMessage: clean(r.error?.message),
            errorStack: clean(r.error?.stack),
          });
        }
        cases.push({
          id,
          file,
          titlePath,
          project: test.projectName,
          tags: spec.tags,
          annotations: test.annotations.map(({ type, description }) =>
            description === undefined ? { type } : { type, description },
          ),
          expectedStatus: test.expectedStatus,
        });
        outcomes.push({
          testId: id,
          outcome: testOutcome(
            test.results.map((r) => r.status),
            test.expectedStatus,
          ),
          playwrightStatus: test.status,
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...describes, child.title]);
  };
  for (const fileSuite of report.suites) walk(fileSuite, []);

  return { run, cases, results, outcomes, warnings };
}
