// flaky --ai: the flaky.categorize and flaky.root-cause tasks (04 §5) on the flaky report.
import type { FailureInput } from '../adapters/results-db.js';
import type { FlakyReport, FlakyTestReport } from '../core/flaky/analyze.js';
import { categorize } from '../core/flaky/categorize.js';
import type { LlmCache } from '../llm/cache.js';
import { groundRootCause } from '../llm/grounding.js';
import type { LlmProvider } from '../llm/provider.js';
import { type CacheMode, preparePrompts } from '../llm/run.js';
import * as categorizeTask from '../llm/tasks/flaky-categorize.js';
import * as rootCauseTask from '../llm/tasks/flaky-root-cause.js';
import { asker } from './ai-ask.js';

// shortcut: at most 10 tests per run (about a minute on a laptop); raise it, or make it a flag, if
// suites with more flaky tests need notes for all of them.
const LIMIT = 10;

export interface FlakyAiDeps {
  provider: LlmProvider;
  cache?: LlmCache;
  cacheMode?: CacheMode;
  redactDomains?: readonly string[];
  numCtx: number;
  /** Newest failures first, up to 3 (results-db recentFailures). */
  failures: (testId: string) => FailureInput[];
  source: (test: FlakyTestReport) => Promise<string | null>;
  onProgress?: (done: number, total: number) => void;
}

export interface FlakyAiTest {
  category?: categorizeTask.AiCategory;
  rootCause?: rootCauseTask.RootCause;
}

export interface FlakyAi {
  model: string;
  promptVersions: Record<string, string>;
  tests: Record<string, FlakyAiTest>;
  dropped: { testId: string; reason: string }[];
  notAnalysed: number;
}

/**
 * Prompt budget at 3 characters per token, under 60% of num_ctx (decisions.md "Prompt budget"):
 * Ollama cuts an overlong prompt from the start, which would drop the system prompt.
 */
export const budget = (numCtx: number, system: string) =>
  Math.max(0, Math.floor(numCtx * 0.6 * 3) - system.length);

/** Escalated first, then quarantine, then investigate (03 §2.4), at most LIMIT. */
function pick(report: FlakyReport): { picked: FlakyTestReport[]; rest: number } {
  const all = [
    ...report.escalated,
    ...report.ranked.filter((r) => r.status === 'quarantine'),
    ...report.ranked.filter((r) => r.status === 'investigate'),
  ];
  return { picked: all.slice(0, LIMIT), rest: Math.max(0, all.length - LIMIT) };
}

export async function flakyAi(
  report: FlakyReport,
  deps: FlakyAiDeps,
): Promise<{ ai: FlakyAi; warnings: string[] }> {
  const { picked, rest } = pick(report);
  const ai: FlakyAi = {
    model: deps.provider.model,
    promptVersions: {
      [categorizeTask.task]: categorizeTask.version,
      [rootCauseTask.task]: rootCauseTask.version,
    },
    tests: {},
    dropped: [],
    notAnalysed: rest,
  };
  const { ask, stopped, warnings, opts } = asker(deps);

  for (const [i, test] of picked.entries()) {
    const failures = deps.failures(test.testId);
    const entry: FlakyAiTest = {};

    const unknown =
      test.category === 'unknown'
        ? failures.find((f) => categorize(f.message, f.status) === 'unknown')
        : undefined;
    if (unknown) {
      const system = categorizeTask.system();
      const category = await ask(
        {
          task: categorizeTask.task,
          promptVersion: categorizeTask.version,
          system,
          user: categorizeTask.buildUser(unknown),
          schema: categorizeTask.schema,
        },
        budget(deps.numCtx, system),
      );
      if (category) entry.category = category;
    }

    if (!stopped()) {
      const user = rootCauseTask.buildUser({
        testTitle: test.titlePath.join(' › '),
        file: test.file,
        tier: test.tier,
        flakeRate: test.flakeRate,
        flakyRuns: test.flakyRuns,
        runs: test.runs,
        category: test.category ?? 'none',
        p50Ms: test.p50Ms,
        p95Ms: test.p95Ms,
        errors: failures,
        sourceExcerpt: await deps.source(test),
      });
      const maxInputChars = budget(deps.numCtx, rootCauseTask.system);
      const answer = await ask(
        {
          task: rootCauseTask.task,
          promptVersion: rootCauseTask.version,
          system: rootCauseTask.system,
          user,
          schema: rootCauseTask.schema,
        },
        maxInputChars,
      );
      if (answer) {
        // Checked against the prompt exactly as the model saw it.
        const prompt = preparePrompts({ system: '', user }, { ...opts, maxInputChars }).user;
        const grounded = groundRootCause(answer, prompt, test);
        if (grounded.ok) entry.rootCause = grounded.answer;
        else ai.dropped.push({ testId: test.testId, reason: grounded.reason });
      }
    }

    if (entry.category || entry.rootCause) ai.tests[test.testId] = entry;
    if (stopped()) break;
    deps.onProgress?.(i + 1, picked.length);
  }

  return { ai, warnings: warnings() };
}
