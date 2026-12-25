import { readdir, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { z } from 'zod';
import { type AttemptStatus, testOutcome } from '../core/flaky/outcome.js';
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

// Only the fields we read; z.object drops the rest.
const ResultSchema = z.object({
  fullName: z.string(),
  historyId: z.string().optional(),
  status: z.enum(['passed', 'failed', 'broken', 'skipped', 'unknown']),
  statusDetails: z
    .object({ message: z.string().optional(), trace: z.string().optional() })
    .optional(),
  start: z.number().optional(),
  stop: z.number().optional(),
  labels: z.array(z.object({ name: z.string(), value: z.string() })),
  // [package name, ...file parts, ...describe titles]: the exact describe titles.
  titlePath: z.array(z.string()),
  parameters: z.array(z.object({ name: z.string(), value: z.string() })).default([]),
});
type AllureResult = z.infer<typeof ResultSchema>;

// decisions.md "Allure statuses": broken (incl. Playwright timeouts) → failed; unknown → interrupted.
const STATUS: Record<AllureResult['status'], AttemptStatus> = {
  passed: 'passed',
  failed: 'failed',
  broken: 'failed',
  skipped: 'skipped',
  unknown: 'interrupted',
};
const HOUR_MS = 60 * 60 * 1000;
/** End of the repeated-retry warning; ingest refuses such a folder without --force. */
export const REPEATED_RETRY = 'folder may contain several runs or --repeat-each';

export interface AllureFile {
  name: string;
  text: string;
}

/** The *-result.json files of an allure-results folder, sorted by name. */
export async function readAllureDir(dir: string): Promise<AllureFile[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    throw new BakeVerifyError(
      `allure-results folder not found: ${dir}`,
      'Pass the folder allure-playwright writes (allure-results by default).',
    );
  }
  const names = entries
    .filter((e) => e.isFile() && e.name.endsWith('-result.json'))
    .map((e) => e.name)
    .sort();
  if (names.length === 0) {
    throw new BakeVerifyError(
      `no *-result.json files in ${dir}`,
      'Run the tests with the allure-playwright reporter first.',
    );
  }
  return Promise.all(
    names.map(async (name) => ({ name, text: await readFile(join(dir, name), 'utf8') })),
  );
}

function parseFile({ name, text }: AllureFile) {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new BakeVerifyError(
      `${name} is not valid JSON: ${(e as Error).message}`,
      'Pass a folder written by allure-playwright.',
    );
  }
  const checked = ResultSchema.safeParse(json);
  if (!checked.success) {
    const issue = checked.error.issues[0];
    throw new BakeVerifyError(
      `${name} has an unexpected shape at ${issuePath(issue?.path)}: ${issue?.message ?? 'invalid'}`,
      'Pass a folder written by allure-playwright 3.x.',
    );
  }
  const r = checked.data;
  // Label " > project > file > describes", always written by allure-playwright (users can
  // override parentSuite/suite/subSuite, not this).
  const parts = r.labels.find((l) => l.name === 'titlePath')?.value.split(' > ');
  if (parts?.[0] !== '' || parts.length < 3) {
    throw new BakeVerifyError(
      `${name} has no usable titlePath label, so its project is unknown`,
      'Use results written by allure-playwright 3.x.',
    );
  }
  // fullName is "file › describes › title" with raw titles, the file relative to rootDir. Titles
  // may contain " › " themselves, so take the describes from the titlePath array: its last d
  // entries, where d is fixed by the describes in the label.
  const sep = r.fullName.indexOf(' › ');
  if (sep < 0) {
    throw new BakeVerifyError(
      `${name} has a fullName without " › " separators: ${r.fullName}`,
      'Turn off useLegacyFullName in the allure-playwright options.',
    );
  }
  const labelDescribes = parts.slice(3).join(' > ');
  let d = 0;
  if (labelDescribes !== '') {
    d = r.titlePath.findIndex((_, i) => r.titlePath.slice(i).join(' > ') === labelDescribes);
    d = d < 0 ? -1 : r.titlePath.length - d;
  }
  const describes = d > 0 ? r.titlePath.slice(-d) : [];
  const prefix = describes.map((t) => `${t} › `).join('');
  const rest = r.fullName.slice(sep + 3);
  if (d < 0 || !rest.startsWith(prefix)) {
    throw new BakeVerifyError(
      `${name}: fullName does not match its titlePath: ${r.fullName}`,
      'Use results written by allure-playwright 3.x.',
    );
  }
  const file = r.fullName.slice(0, sep);
  const titlePath = [...describes, rest.slice(prefix.length)];
  const retry = Number(r.parameters.find((p) => p.name === 'Retry')?.value ?? 0);
  return { name, r, file, titlePath, project: parts[1] ?? '', retry };
}

/** Parse allure-playwright result files into test_case / test_run / test_result rows (03 §2.1). */
export function parseAllureResults(files: AllureFile[], opts: ParseOptions = {}): ParsedReport {
  if (files.length === 0) {
    throw new BakeVerifyError(
      'no Allure result files to parse',
      'Run the tests with the allure-playwright reporter first.',
    );
  }
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const testDir = normalizeTestDir(opts.testDir);
  const parsed = sorted.map(parseFile);

  // Group attempts by our test id (decisions.md); historyId is only a cross-check.
  const groups = new Map<
    string,
    { case: ParsedTestCase; label: string; attempts: typeof parsed }
  >();
  for (const a of parsed) {
    const file = posix.join(testDir, toPosix(a.file));
    const id = testId(file, a.titlePath, a.project);
    const group = groups.get(id) ?? {
      case: {
        id,
        file,
        titlePath: a.titlePath,
        project: a.project,
        tags: a.r.labels.filter((l) => l.name === 'tag').map((l) => l.value),
        annotations: [],
        expectedStatus: 'passed',
      },
      label: `${file} > ${a.titlePath.join(' > ')} [${a.project}]`,
      attempts: [],
    };
    group.attempts.push(a);
    groups.set(id, group);
  }

  const startMs = parsed.flatMap((a) => (a.r.start === undefined ? [] : [a.r.start]));
  const run = {
    id: sha16(sorted.map((f) => `${f.name}\u0000${f.text}\u0000`).join('')),
    source: 'allure' as const,
    ...ciContext(opts),
    startedAt: startMs.length > 0 ? new Date(Math.min(...startMs)).toISOString() : null,
  };

  const cases: ParsedTestCase[] = [];
  const results: ParsedResult[] = [];
  const outcomes: ParsedOutcome[] = [];
  const warnings: string[] = [];
  const historyOwner = new Map<string, string>();

  for (const { case: c, label, attempts } of groups.values()) {
    // 03 §2.1: order by start; ties by stop, then file name, so the order never varies.
    attempts.sort(
      (a, b) =>
        (a.r.start ?? Infinity) - (b.r.start ?? Infinity) ||
        (a.r.stop ?? Infinity) - (b.r.stop ?? Infinity) ||
        (a.name < b.name ? -1 : 1),
    );
    const statuses = attempts.map((a) => STATUS[a.r.status]);
    // decisions.md: Allure has no expectedStatus; test.fail() that fails is already "passed".
    c.expectedStatus = statuses.every((s) => s === 'skipped') ? 'skipped' : 'passed';

    const historyIds = [...new Set(attempts.flatMap((a) => a.r.historyId ?? []))];
    if (historyIds.length > 1) {
      warnings.push(
        `${label}: its result files have different historyIds (${historyIds.join(', ')})`,
      );
    }
    for (const h of historyIds) {
      const owner = historyOwner.get(h);
      if (owner === undefined) historyOwner.set(h, label);
      else warnings.push(`historyId ${h} is shared by ${owner} and ${label}`);
    }
    const times = attempts.flatMap((a) => (a.r.start === undefined ? [] : [a.r.start]));
    if (times.length > 1 && Math.max(...times) - Math.min(...times) > HOUR_MS) {
      warnings.push(
        `${label}: attempts start more than 1 hour apart; folder may contain several runs; clean allure-results before each run`,
      );
    }

    const retries = attempts.map((a) => a.retry);
    const repeated = retries.find((n, i) => retries.indexOf(n) !== i);
    if (repeated !== undefined) {
      warnings.push(
        `${label}: retry ${String(repeated)} appears more than once; ${REPEATED_RETRY}`,
      );
    }

    attempts.forEach(({ r }, attempt) => {
      const duration = r.start !== undefined && r.stop !== undefined ? r.stop - r.start : undefined;
      results.push({
        runId: run.id,
        testId: c.id,
        attempt,
        status: STATUS[r.status],
        durationMs: duration === undefined || duration < 0 ? null : Math.round(duration),
        errorMessage: clean(r.statusDetails?.message),
        errorStack: clean(r.statusDetails?.trace),
      });
    });
    cases.push(c);
    outcomes.push({
      testId: c.id,
      outcome: testOutcome(statuses, c.expectedStatus),
      playwrightStatus: null,
    });
  }

  return { run, cases, results, outcomes, warnings };
}
