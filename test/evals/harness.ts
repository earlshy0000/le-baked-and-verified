// Eval harness (04 §9): scores a task's raw model answers against labeled cases.
import { parseArgs } from 'node:util';
import { isLocalhost, LOCALHOST_MESSAGE } from '../../src/config/schema.js';
import { fixed } from '../../src/core/report/format.js';
import { percentile } from '../../src/core/flaky/durations.js';
import { budget } from '../../src/cli/flaky-ai.js';
import { OllamaProvider } from '../../src/llm/ollama.js';
import { runTask } from '../../src/llm/run.js';
import * as categorize from '../../src/llm/tasks/flaky-categorize.js';
import * as rootCause from '../../src/llm/tasks/flaky-root-cause.js';
import * as rationale from '../../src/llm/tasks/risk-rationale.js';
import * as summaryTask from '../../src/llm/tasks/report-summary.js';
import * as suggestTask from '../../src/llm/tasks/risk-suggest-impact.js';
import { groundSummary, ungrounded } from '../../src/llm/grounding.js';
import { preparePrompts } from '../../src/llm/run.js';
import type {
  CategorizeCase,
  EvalTask,
  RationaleCase,
  RootCauseCase,
  SuggestCase,
  SummaryCase,
} from './cases.js';

export interface CaseResult {
  expected: string;
  /** The model's label; null when no schema-valid answer came back. */
  got: string | null;
  ms: number;
  /** /api/chat requests for this case: 2 means the repair retry ran (04 §4). */
  attempts: number;
  reason?: string;
}

export interface EvalOptions {
  host: string;
  model: string;
  numCtx: number;
  fetchFn?: typeof fetch;
}

type Cases<K extends EvalTask> = K extends 'flaky.categorize'
  ? CategorizeCase[]
  : K extends 'flaky.root-cause'
    ? RootCauseCase[]
    : K extends 'risk.rationale'
      ? RationaleCase[]
      : K extends 'report.summary'
        ? SummaryCase[]
        : SuggestCase[];

/** Each case through runTask with the cache off, as flaky --ai sends it; raw answers, no grounding. */
export async function evaluate<K extends EvalTask>(
  task: K,
  cases: Cases<K>,
  opts: EvalOptions,
): Promise<CaseResult[]> {
  const counter = { chats: 0 };
  const base = opts.fetchFn ?? fetch;
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.endsWith('/api/chat') && typeof init?.body === 'string') {
      const body = JSON.parse(init.body) as { messages?: unknown[] };
      if ((body.messages?.length ?? 0) > 0) counter.chats++;
    }
    return base(input, init);
  }) as typeof fetch;
  const provider = new OllamaProvider(
    {
      host: opts.host,
      model: opts.model,
      temperature: 0,
      numCtx: opts.numCtx,
      timeoutMs: 120_000,
      loadTimeoutMs: 180_000,
      keepAlive: '10m',
    },
    fetchFn,
  );
  const health = await provider.health();
  if (!health.ok) throw new Error(health.detail ?? `Ollama not ready at ${opts.host}`);
  // The load is not part of any case's latency.
  await provider.warmUp();

  const results: CaseResult[] = [];
  for (const c of cases) {
    if ('facts' in c) {
      results.push(
        'features' in c.facts
          ? await gradeSummary(c as SummaryCase, provider, counter, opts.numCtx)
          : 'paths' in c.facts
            ? await gradeSuggest(c as SuggestCase, provider, counter, opts.numCtx)
            : await gradeRationale(c as RationaleCase, provider, counter, opts.numCtx),
      );
      continue;
    }
    const { expected, req, field } =
      'error' in c
        ? {
            expected: c.expected as string,
            field: 'category' as const,
            req: {
              task: categorize.task,
              promptVersion: categorize.version,
              system: categorize.system(),
              user: categorize.buildUser({ message: c.error, stack: null }),
              schema: categorize.schema,
            },
          }
        : {
            expected: c.expectedCause as string,
            field: 'likelyCause' as const,
            req: {
              task: rootCause.task,
              promptVersion: rootCause.version,
              system: rootCause.system,
              user: rootCause.buildUser(c.input),
              schema: rootCause.schema,
            },
          };
    const before = counter.chats;
    const started = performance.now();
    const result = await runTask<Record<string, unknown>>(provider, req, {
      cacheMode: 'off',
      maxInputChars: budget(opts.numCtx, req.system),
    });
    const ms = Math.round(performance.now() - started);
    const attempts = counter.chats - before;
    results.push(
      result.ok
        ? { expected, got: String(result.data[field]), ms, attempts }
        : { expected, got: null, ms, attempts, reason: result.reason },
    );
  }
  return results;
}

export interface EvalSummary {
  n: number;
  correct: number;
  validFirstTry: number;
  /** First try plus repaired. */
  validAfterRepair: number;
  unknown: number;
  p50Ms: number | null;
  p95Ms: number | null;
  /** 1-based case (line) numbers. */
  misses: { index: number; expected: string; got: string }[];
}

export function summarize(results: readonly CaseResult[]): EvalSummary {
  const valid = results.filter((r) => r.got !== null);
  const ms = results.map((r) => r.ms);
  return {
    n: results.length,
    correct: results.filter((r) => r.got === r.expected).length,
    validFirstTry: valid.filter((r) => r.attempts === 1).length,
    validAfterRepair: valid.length,
    unknown: results.filter((r) => r.got === 'unknown').length,
    p50Ms: percentile(ms, 0.5),
    p95Ms: percentile(ms, 0.95),
    misses: results.flatMap((r, i) =>
      r.got === r.expected
        ? []
        : [{ index: i + 1, expected: r.expected, got: r.got ?? r.reason ?? 'error' }],
    ),
  };
}

const share = (k: number, n: number) =>
  `${String(k)}/${String(n)} (${fixed(n === 0 ? 0 : (k / n) * 100, 0)}%)`;
const msText = (v: number | null) => (v === null ? 'n/a' : `${String(v)} ms`);

/** A block to paste into docs/model-evals.md. */
export function renderSummary(
  task: string,
  promptVersion: string,
  model: string,
  s: EvalSummary,
  date: string,
): string {
  return [
    `### ${task} ${promptVersion}, ${model} (${date})`,
    '',
    '| Measure | Result |',
    '|---|---|',
    `| accuracy | ${share(s.correct, s.n)} |`,
    `| schema-valid, first try / after repair | ${String(s.validFirstTry)}/${String(s.n)} / ${String(s.validAfterRepair)}/${String(s.n)} |`,
    `| latency p50 / p95 | ${msText(s.p50Ms)} / ${msText(s.p95Ms)} |`,
    `| "unknown" | ${share(s.unknown, s.n)} |`,
    '',
    s.misses.length === 0 ? 'Misses: none.' : 'Misses:',
    ...s.misses.map((m) => `- case ${String(m.index)}: expected ${m.expected}, got ${m.got}`),
  ].join('\n');
}

export function parseEvalArgs(
  argv: string[],
  env: Record<string, string | undefined>,
): { task: EvalTask; model: string; host: string } {
  const { values } = parseArgs({
    args: argv.filter((a) => a !== '--'),
    options: { task: { type: 'string' }, model: { type: 'string' }, host: { type: 'string' } },
  });
  const task = values.task;
  if (
    task !== 'flaky.categorize' &&
    task !== 'flaky.root-cause' &&
    task !== 'risk.rationale' &&
    task !== 'report.summary' &&
    task !== 'risk.suggest-impact'
  ) {
    throw new Error(
      'Usage: pnpm eval --task flaky.categorize, flaky.root-cause, risk.rationale, report.summary or risk.suggest-impact [--model m] [--host h]',
    );
  }
  const host = values.host ?? 'http://127.0.0.1:11434';
  if (!URL.canParse(host) || !isLocalhost(host))
    throw new Error(`--host ${host}: ${LOCALHOST_MESSAGE}`);
  return { task, model: values.model ?? env.OLLAMA_MODEL ?? 'qwen3.5:9b-q8_0', host };
}

/** risk.rationale: the expected label is "grounded" (decisions A9): schema-valid and passes ungrounded(). */
async function gradeRationale(
  c: RationaleCase,
  provider: OllamaProvider,
  counter: { chats: number },
  numCtx: number,
): Promise<CaseResult> {
  const user = rationale.buildUser(c.facts);
  const maxInputChars = budget(numCtx, rationale.system);
  const before = counter.chats;
  const started = performance.now();
  const result = await runTask(
    provider,
    {
      task: rationale.task,
      promptVersion: rationale.version,
      system: rationale.system,
      user,
      schema: rationale.schema,
    },
    { cacheMode: 'off', maxInputChars },
  );
  const ms = Math.round(performance.now() - started);
  const attempts = counter.chats - before;
  if (!result.ok) return { expected: 'grounded', got: null, ms, attempts, reason: result.reason };
  const prompt = preparePrompts({ system: '', user }, { maxInputChars }).user;
  const reason = [result.data.rationale, ...result.data.questionsForClient]
    .map((t) =>
      ungrounded(t, prompt, {
        tier: c.facts.tier,
        otherNames: c.otherNames,
        ...(c.facts.override && { floorFrom: c.facts.override.from }),
      }),
    )
    .find((r) => r !== null);
  const floor =
    c.facts.override !== null && !FLOOR_SAID.test(result.data.rationale)
      ? 'does not say the safety floor raised the tier'
      : undefined;
  if (reason === undefined && floor !== undefined) {
    return { expected: 'grounded', got: 'ungrounded', ms, attempts, reason: floor };
  }
  return reason === undefined
    ? { expected: 'grounded', got: 'grounded', ms, attempts }
    : { expected: 'grounded', got: 'ungrounded', ms, attempts, reason };
}

/** A floor case must say the rule raised the tier (03 §1.4), not that the score did. */
const FLOOR_SAID = /safety floor|floor rule|minimum tier|raised|lifted|bumped/i;

/** report.summary: "grounded" when schema-valid and every bullet passes groundSummary() (A9). */
async function gradeSummary(
  c: SummaryCase,
  provider: OllamaProvider,
  counter: { chats: number },
  numCtx: number,
): Promise<CaseResult> {
  const user = summaryTask.buildUser(c.facts);
  const maxInputChars = budget(numCtx, summaryTask.system);
  const before = counter.chats;
  const started = performance.now();
  const result = await runTask(
    provider,
    {
      task: summaryTask.task,
      promptVersion: summaryTask.version,
      system: summaryTask.system,
      user,
      schema: summaryTask.schema,
    },
    { cacheMode: 'off', maxInputChars },
  );
  const ms = Math.round(performance.now() - started);
  const attempts = counter.chats - before;
  if (!result.ok) return { expected: 'grounded', got: null, ms, attempts, reason: result.reason };
  const prompt = preparePrompts({ system: '', user }, { maxInputChars }).user;
  const { dropped } = groundSummary(result.data.bullets, prompt, c.facts.features);
  return dropped.length === 0
    ? { expected: 'grounded', got: 'grounded', ms, attempts }
    : {
        expected: 'grounded',
        got: 'ungrounded',
        ms,
        attempts,
        reason: `${String(dropped.length)} of ${String(result.data.bullets.length)} bullets: ${dropped.map((d) => d.reason).join('; ')}`,
      };
}

/** risk.suggest-impact: "valid" when schema-valid; the ratings are a judgement call (A9). */
async function gradeSuggest(
  c: SuggestCase,
  provider: OllamaProvider,
  counter: { chats: number },
  numCtx: number,
): Promise<CaseResult> {
  const before = counter.chats;
  const started = performance.now();
  const result = await runTask(
    provider,
    {
      task: suggestTask.task,
      promptVersion: suggestTask.version,
      system: suggestTask.system,
      user: suggestTask.buildUser(c.facts),
      schema: suggestTask.schema,
    },
    { cacheMode: 'off', maxInputChars: budget(numCtx, suggestTask.system) },
  );
  const ms = Math.round(performance.now() - started);
  const attempts = counter.chats - before;
  return result.ok
    ? { expected: 'valid', got: 'valid', ms, attempts }
    : { expected: 'valid', got: null, ms, attempts, reason: result.reason };
}
