import { dirname, resolve } from 'node:path';
import { Command } from 'commander';
import { defaultConfigPath, loadProject } from '../adapters/config-file.js';
import type { Config } from '../config/schema.js';
import { openDb, resolveDbPath } from '../adapters/db.js';
import { sqliteCache } from '../adapters/llm-cache.js';
import { readFlakyInput, recentFailures } from '../adapters/results-db.js';
import { testSourceExcerpt } from '../adapters/test-source.js';
import { tierByTestFile } from '../adapters/test-files.js';
import { type FlakyReport, type FlakyTestReport, analyzeFlakiness } from '../core/flaky/analyze.js';
import { type Category, FIX_HINTS } from '../core/flaky/categorize.js';
import { fixed } from '../core/report/format.js';
import { BakeVerifyError } from '../errors.js';
import { withAi } from '../llm/attach.js';
import { aiStatus, cacheMode, providerFor } from '../llm/select.js';
import { type FlakyAi, flakyAi } from './flaky-ai.js';
import { assessProject, formatTable, printWarnings } from './assess.js';

/** --since 30d → 30. Whole days only, like flaky.windowDays. */
export function parseSince(since: string): number {
  const m = /^([1-9]\d*)d$/.exec(since);
  if (!m) {
    throw new BakeVerifyError(
      `--since must be a whole number of days such as 30d, got "${since}"`,
      'Use for example --since 7d.',
    );
  }
  return Number(m[1]);
}

/**
 * Reads the stored results and ranks flakiness (03 §2). Tiers come from a live assessment
 * (decisions.md "Tiers for escalation"); if that fails, the ranking still runs without them.
 */
export async function flakyProject(
  configPath: string,
  opts: {
    since?: string;
    ai?: boolean;
    cache?: boolean;
    onProgress?: (done: number, total: number) => void;
  },
  now = new Date(),
  fetchFn: typeof fetch = fetch,
): Promise<{
  report: FlakyReport | null;
  /** The window used (--since, else flaky.windowDays) and the flaky settings, for reports. */
  windowDays: number;
  flaky: Config['flaky'];
  projectName: string;
  warnings: { message: string }[];
  /** The AI status line (04 §3), when AI is on and reachable. */
  aiStatus: string | null;
  ai: FlakyAi | null;
}> {
  const { config, features } = await loadProject(configPath);
  const windowDays = opts.since === undefined ? config.flaky.windowDays : parseSince(opts.since);
  const db = openDb(resolveDbPath(configPath, config));
  let input;
  try {
    input = readFlakyInput(db);
  } finally {
    db.close();
  }
  const base = { windowDays, flaky: config.flaky, projectName: config.project.name };
  if (input.runs.length === 0)
    return { ...base, report: null, warnings: [], aiStatus: null, ai: null };

  const warnings: { message: string }[] = [];
  const provider = providerFor(config, { ai: opts.ai === true }, fetchFn);
  const mode = cacheMode(config, { cache: opts.cache ?? true });
  let statusLine: string | null = null;
  if (opts.ai) {
    const status = await aiStatus(provider, config, mode);
    if (status.ok) statusLine = status.line;
    else warnings.push({ message: status.line });
  }
  try {
    const { assessments } = await assessProject(configPath, now);
    const tiers = new Map(assessments.map((a) => [a.featureId, a.tier]));
    const byFile = tierByTestFile(features.features, tiers, [
      ...new Set(input.tests.map((t) => t.file)),
    ]);
    for (const t of input.tests) {
      const tier = byFile.get(t.file);
      if (tier !== undefined) t.tier = tier;
    }
  } catch (err) {
    warnings.push({
      message: `P0 escalation is off: could not assess features: ${(err as Error).message}`,
    });
  }
  const report = analyzeFlakiness(input, { ...config.flaky, windowDays }, now);
  let ai: FlakyAi | null = null;
  if (statusLine !== null) {
    const repoPath = resolve(dirname(configPath), config.project.repoPath);
    const aiDb = openDb(resolveDbPath(configPath, config));
    try {
      const result = await flakyAi(report, {
        provider,
        ...(mode !== 'off' && { cache: sqliteCache(aiDb) }),
        cacheMode: mode,
        redactDomains: config.project.redactDomains ?? [],
        numCtx: config.llm.numCtx,
        failures: (testId) => recentFailures(aiDb, testId, 3),
        source: (t) => testSourceExcerpt(repoPath, t.file, t.titlePath),
        ...(opts.onProgress && { onProgress: opts.onProgress }),
      });
      ai = result.ai;
      warnings.push(...result.warnings.map((message) => ({ message })));
    } finally {
      aiDb.close();
    }
  }
  return {
    ...base,
    report,
    warnings: [...report.warnings.map((message) => ({ message })), ...warnings],
    aiStatus: statusLine,
    ai,
  };
}

const testLabel = (r: FlakyTestReport) => `${r.file} › ${r.titlePath.join(' › ')} [${r.project}]`;

/** Rule category, with the AI's next to it for an unknown one (decisions.md "AI category"). */
function categoryCell(r: FlakyTestReport, ai: FlakyAi | null): string {
  const guess = ai?.tests[r.testId]?.category;
  if (guess === undefined || r.category !== 'unknown') return r.category ?? '-';
  return guess.confidence === 'low'
    ? `unknown (AI guess: ${guess.category})`
    : `${guess.category} (AI)`;
}

/** AI category of a test at medium or high confidence, whose fix hint is shown. */
const aiCategory = (r: FlakyTestReport, ai: FlakyAi | null): Category | null => {
  const guess = ai?.tests[r.testId]?.category;
  return r.category === 'unknown' && guess && guess.confidence !== 'low' ? guess.category : null;
};

/**
 * Escalated tests first, then the ranked tests at investigate or quarantine (03 §2.4). With AI,
 * the AI categories and the AI-assisted notes, marked for review (03 §4.4).
 */
export function renderFlakyReport(
  report: FlakyReport,
  minRuns: number,
  ai: FlakyAi | null = null,
): string {
  const ranked = report.ranked.filter((r) => r.status !== 'stable');
  const row = (rank: string, r: FlakyTestReport) => [
    rank,
    r.status,
    r.tier ?? '-',
    `${String(r.flakyRuns)}/${String(r.runs)}`,
    `${fixed(r.flakeRate * 100, 1)}%`,
    fixed(r.wilson, 3),
    categoryCell(r, ai),
    r.p95Ms === null ? '-' : `${fixed(r.p95Ms / 1000, 1)}s${r.slow ? ' slow' : ''}`,
    testLabel(r),
  ];
  const shown = [...report.escalated, ...ranked];
  const out = [
    shown.length === 0
      ? 'No tests at investigate or quarantine.'
      : formatTable(
          ['Rank', 'Status', 'Tier', 'Flaky', 'Rate', 'Wilson', 'Category', 'p95', 'Test'],
          [
            ...report.escalated.map((r) => row('ESCALATE', r)),
            ...ranked.map((r, i) => row(String(i + 1), r)),
          ],
        ),
  ];
  const stable = report.ranked.length - ranked.length;
  if (stable > 0)
    out.push('', `${String(stable)} stable tests not shown (--json lists every test).`);
  if (report.insufficient.length > 0) {
    const n = report.insufficient.length;
    out.push(
      '',
      `Insufficient data (fewer than ${String(minRuns)} runs): ${String(n)} test${n === 1 ? '' : 's'}`,
      ...report.insufficient.map((r) => `  ${testLabel(r)}: ${String(r.runs)} runs`),
    );
  }
  const categories = (Object.keys(FIX_HINTS) as Category[]).filter((c) =>
    shown.some((r) => r.category === c),
  );
  const aiCategories = (Object.keys(FIX_HINTS) as Category[]).filter(
    (c) => !categories.includes(c) && shown.some((r) => aiCategory(r, ai) === c),
  );
  if (categories.length + aiCategories.length > 0) {
    out.push(
      '',
      'Fix hints:',
      ...categories.map((c) => `  ${c}: ${FIX_HINTS[c]}`),
      ...aiCategories.map((c) => `  ${c} (AI): ${FIX_HINTS[c]}`),
    );
  }
  if (ai) out.push(...renderAiNotes(shown, ai));
  return out.join('\n');
}

function renderAiNotes(shown: FlakyTestReport[], ai: FlakyAi): string[] {
  const out: string[] = [];
  const notes = shown.flatMap((r) => {
    const rc = ai.tests[r.testId]?.rootCause;
    return rc ? [{ r, rc }] : [];
  });
  if (notes.length > 0) {
    out.push(
      '',
      `AI-assisted notes (${ai.model}, flaky.root-cause ${ai.promptVersions['flaky.root-cause'] ?? '?'}): review before sharing`,
    );
    for (const { r, rc } of notes) {
      out.push(
        `  ${testLabel(r)}`,
        `    likely cause: ${rc.likelyCause} (${rc.confidence})`,
        `    ${rc.explanation}`,
        `    fix: ${rc.suggestedFix}`,
      );
    }
  }
  if (ai.dropped.length > 0) {
    out.push(
      '',
      `AI notes dropped: ${String(ai.dropped.length)} (a rate, count or tier that contradicts the computed results)`,
    );
  }
  if (ai.notAnalysed > 0) {
    out.push(
      `Not analysed by AI (limit 10): ${String(ai.notAnalysed)} test${ai.notAnalysed === 1 ? '' : 's'}`,
    );
  }
  return out;
}

export function flakyCommand(): Command {
  return new Command('flaky')
    .description('rank flaky tests from the ingested results (03 §2)')
    .option('-c, --config <path>', 'config file', defaultConfigPath())
    .option('--since <days>', 'window, e.g. 30d (default: flaky.windowDays)')
    .option('--json', 'machine-readable output (full precision, every test)')
    .option('--ai', 'use the local model (Ollama) where it helps; off by default')
    .option('--no-ai', 'never call the model (the default; wins if given after --ai)')
    .option('--no-cache', 'ask the model again instead of reusing saved answers (still saves them)')
    .action(
      async (opts: {
        config: string;
        since?: string;
        json?: boolean;
        ai?: boolean;
        cache: boolean;
      }) => {
        const configPath = resolve(opts.config);
        const tty = process.stderr.isTTY;
        const {
          report,
          warnings,
          aiStatus: status,
          ai,
        } = await flakyProject(configPath, {
          ...(opts.since !== undefined && { since: opts.since }),
          ai: opts.ai === true,
          cache: opts.cache,
          onProgress: (done, total) => {
            if (!tty) return;
            process.stderr.write(
              `\rflaky --ai: analysing ${String(total)} tests [${String(done)}/${String(total)}]`,
            );
            if (done === total) process.stderr.write('\n');
          },
        });
        printWarnings(warnings);
        if (status !== null) console.error(status);
        if (opts.json) {
          console.log(
            JSON.stringify({ report: report && ai ? withAi(report, ai) : report, warnings }),
          );
        } else if (report === null) {
          console.log('No results yet: run bake-verify ingest <report> first.');
        } else {
          const { config } = await loadProject(configPath);
          console.log(renderFlakyReport(report, config.flaky.minRuns, ai));
        }
      },
    );
}
