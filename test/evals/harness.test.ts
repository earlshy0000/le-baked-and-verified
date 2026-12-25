import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CATEGORY_DEFINITIONS } from '../../src/core/flaky/categorize.js';
import { LIKELY_CAUSE_DEFINITIONS } from '../../src/llm/tasks/flaky-root-cause.js';
import {
  CASE_FILES,
  categorizeCase,
  loadCases,
  rationaleCase,
  rootCauseCase,
  suggestCase,
  summaryCase,
} from './cases.js';
import { type CaseResult, evaluate, parseEvalArgs, renderSummary, summarize } from './harness.js';

describe('labeled cases (04 §9)', () => {
  it('categorize.jsonl: 30 valid cases, every category at least twice', () => {
    const cases = loadCases(CASE_FILES['flaky.categorize'], categorizeCase);
    expect(cases).toHaveLength(30);
    for (const category of Object.keys(CATEGORY_DEFINITIONS)) {
      expect(cases.filter((c) => c.expected === category).length, category).toBeGreaterThanOrEqual(
        2,
      );
    }
  });

  it('root-cause.jsonl: 30 valid cases, every likely cause at least once', () => {
    const cases = loadCases(CASE_FILES['flaky.root-cause'], rootCauseCase);
    expect(cases).toHaveLength(30);
    for (const cause of Object.keys(LIKELY_CAUSE_DEFINITIONS)) {
      expect(
        cases.some((c) => c.expectedCause === cause),
        cause,
      ).toBe(true);
    }
  });

  it('rationale.jsonl: 11 valid cases covering all four tiers and the floor from P3 and P2', () => {
    const cases = loadCases(CASE_FILES['risk.rationale'], rationaleCase);
    expect(cases).toHaveLength(11);
    expect(new Set(cases.map((c) => c.facts.tier))).toEqual(new Set(['P0', 'P1', 'P2', 'P3']));
    expect(cases.flatMap((c) => (c.facts.override ? [c.facts.override.from] : [])).sort()).toEqual([
      'P2',
      'P3',
    ]);
  });

  it('summary.jsonl: 10 valid cases, with and without P0 features, one with an override', () => {
    const cases = loadCases(CASE_FILES['report.summary'], summaryCase);
    expect(cases).toHaveLength(10);
    const hasP0 = cases.map((c) => c.facts.features.some((f) => f.tier === 'P0'));
    expect(hasP0).toContain(true);
    expect(hasP0).toContain(false);
    expect(cases.some((c) => c.facts.features.some((f) => f.override !== null))).toBe(true);
  });

  it('suggest.jsonl: 10 valid cases, one without a description and one without paths', () => {
    const cases = loadCases(CASE_FILES['risk.suggest-impact'], suggestCase);
    expect(cases).toHaveLength(10);
    expect(cases.some((c) => c.facts.description === null)).toBe(true);
    expect(cases.some((c) => c.facts.paths.length === 0)).toBe(true);
  });

  it('names the line of a bad case', () => {
    const dir = mkdtempSync(join(tmpdir(), 'evals-'));
    try {
      const file = join(dir, 'c.jsonl');
      writeFileSync(file, '{"error":"x","expected":"timeout"}\n{"error":"y","expected":"slow"}\n');
      expect(() => loadCases(file, categorizeCase)).toThrow(/c\.jsonl:2: /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const r = (expected: string, got: string | null, ms: number, attempts: number): CaseResult => ({
  expected,
  got,
  ms,
  attempts,
  ...(got === null && { reason: 'invalid-output' }),
});

describe('summarize', () => {
  const results = [
    r('timeout', 'timeout', 100, 1),
    r('locator', 'locator', 200, 2),
    r('network', 'unknown', 300, 1),
    r('assertion', null, 400, 2),
  ];

  it('counts accuracy, first-try and after-repair validity, unknowns and misses', () => {
    expect(summarize(results)).toEqual({
      n: 4,
      correct: 2,
      validFirstTry: 2,
      validAfterRepair: 3,
      unknown: 1,
      p50Ms: 200,
      p95Ms: 400,
      misses: [
        { index: 3, expected: 'network', got: 'unknown' },
        { index: 4, expected: 'assertion', got: 'invalid-output' },
      ],
    });
  });

  it('renders a Markdown block for docs/model-evals.md', () => {
    const text = renderSummary(
      'flaky.categorize',
      'v1',
      'qwen3.5:9b-q8_0',
      summarize(results),
      '2026-12-23',
    );
    expect(text).toContain('### flaky.categorize v1, qwen3.5:9b-q8_0 (2026-12-23)');
    expect(text).toContain('| accuracy | 2/4 (50%) |');
    expect(text).toContain('| schema-valid, first try / after repair | 2/4 / 3/4 |');
    expect(text).toContain('| latency p50 / p95 | 200 ms / 400 ms |');
    expect(text).toContain('| "unknown" | 1/4 (25%) |');
    expect(text).toContain('- case 4: expected assertion, got invalid-output');
  });
});

/** Ollama on localhost: the warm-up, then the queued /api/chat answers in order. */
function ollama(answers: string[]) {
  const chats: unknown[] = [];
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.endsWith('/api/tags')) {
      return Promise.resolve(Response.json({ models: [{ name: 'qwen3.5:9b-q8_0' }] }));
    }
    const body = JSON.parse(init?.body as string) as { messages: unknown[] };
    if (body.messages.length === 0) {
      return Promise.resolve(
        Response.json({ message: { role: 'assistant', content: '' }, done: true }),
      );
    }
    chats.push(body);
    const content = answers.shift() ?? 'not json';
    return Promise.resolve(
      Response.json({ message: { role: 'assistant', content }, done: true, done_reason: 'stop' }),
    );
  }) as typeof fetch;
  return { fetchFn, chats };
}

describe('evaluate (mocked Ollama)', () => {
  const opts = { host: 'http://127.0.0.1:11434', model: 'qwen3.5:9b-q8_0', numCtx: 8192 };
  const cases = [
    { error: 'Test timeout of 30000ms exceeded.', expected: 'timeout' as const },
    { error: 'net::ERR_CONNECTION_RESET', expected: 'network' as const },
    { error: 'Error: Something went wrong', expected: 'unknown' as const },
  ];

  it('scores each case, counting a repair by the second request', async () => {
    const { fetchFn, chats } = ollama([
      '{"category":"timeout","confidence":"high"}',
      '{"category":"nope"}',
      '{"category":"network","confidence":"high"}',
      'bad',
      'still bad',
    ]);
    const results = await evaluate('flaky.categorize', cases, { ...opts, fetchFn });
    expect(results.map((x) => ({ ...x, ms: 0 }))).toEqual([
      { expected: 'timeout', got: 'timeout', attempts: 1, ms: 0 },
      { expected: 'network', got: 'network', attempts: 2, ms: 0 },
      { expected: 'unknown', got: null, attempts: 2, reason: 'invalid-output', ms: 0 },
    ]);
    expect(chats).toHaveLength(5);
  });

  it('stops before the cases when the model is not pulled', async () => {
    const { fetchFn } = ollama([]);
    await expect(
      evaluate('flaky.categorize', cases, { ...opts, model: 'other:1b', fetchFn }),
    ).rejects.toThrow(/ollama pull other:1b/);
  });
});

describe('evaluate risk.rationale (mocked Ollama; scored on schema-valid and grounded, A9)', () => {
  it('labels each answer grounded or ungrounded', async () => {
    const opts = { host: 'http://127.0.0.1:11434', model: 'qwen3.5:9b-q8_0', numCtx: 8192 };
    const [c] = loadCases(CASE_FILES['risk.rationale'], rationaleCase);
    if (!c) throw new Error('no case');
    const { fetchFn } = ollama([
      '{"rationale":"Checkout scores 18.68 and stays P0.","questionsForClient":[]}',
      '{"rationale":"Checkout scores 99.","questionsForClient":[]}',
    ]);
    const results = await evaluate('risk.rationale', [c, c], { ...opts, fetchFn });
    expect(results.map((x) => [x.expected, x.got, x.reason])).toEqual([
      ['grounded', 'grounded', undefined],
      ['grounded', 'ungrounded', 'number 99 is not in the input'],
    ]);
  });
});

describe('evaluate risk.rationale on a safety-floor case', () => {
  it('is ungrounded unless the answer says the floor raised the tier', async () => {
    const opts = { host: 'http://127.0.0.1:11434', model: 'qwen3.5:9b-q8_0', numCtx: 8192 };
    const c = loadCases(CASE_FILES['risk.rationale'], rationaleCase).find(
      (x) => x.facts.id === 'admin',
    );
    if (!c) throw new Error('no case');
    const { fetchFn } = ollama([
      '{"rationale":"The safety floor raised it to P1 because dataIntegrity is rated 5; the score 4.08 alone gives P3.","questionsForClient":[]}',
      '{"rationale":"Admin user management is P1 with a score of 4.08.","questionsForClient":[]}',
    ]);
    const results = await evaluate('risk.rationale', [c, c], { ...opts, fetchFn });
    expect(results.map((x) => [x.got, x.reason])).toEqual([
      ['grounded', undefined],
      ['ungrounded', 'does not say the safety floor raised the tier'],
    ]);
  });
});

describe('evaluate report.summary (mocked Ollama; scored on schema-valid and grounded, A9)', () => {
  it('labels an answer ungrounded when any bullet fails', async () => {
    const opts = { host: 'http://127.0.0.1:11434', model: 'qwen3.5:9b-q8_0', numCtx: 8192 };
    const [c] = loadCases(CASE_FILES['report.summary'], summaryCase);
    if (!c) throw new Error('no case');
    const { fetchFn } = ollama([
      '{"bullets":["Checkout & payment is P0 at 18.9."]}',
      '{"bullets":["Checkout & payment is P0.","Fix 77 tests."]}',
    ]);
    const results = await evaluate('report.summary', [c, c], { ...opts, fetchFn });
    expect(results.map((x) => [x.expected, x.got, x.reason])).toEqual([
      ['grounded', 'grounded', undefined],
      ['grounded', 'ungrounded', '1 of 2 bullets: number 77 is not in the input'],
    ]);
  });
});

describe('evaluate risk.suggest-impact (mocked Ollama; scored on schema-valid only, A9)', () => {
  it('labels an answer valid or not', async () => {
    const opts = { host: 'http://127.0.0.1:11434', model: 'qwen3.5:9b-q8_0', numCtx: 8192 };
    const [c] = loadCases(CASE_FILES['risk.suggest-impact'], suggestCase);
    if (!c) throw new Error('no case');
    const ok =
      '{"revenue":5,"usersAffected":5,"dataIntegrity":4,"regulatory":3,"reputation":5,"reasons":{},"questionsForClient":[]}';
    const { fetchFn } = ollama([ok, '{"revenue":9}', 'still bad']);
    const results = await evaluate('risk.suggest-impact', [c, c], { ...opts, fetchFn });
    expect(results.map((x) => [x.expected, x.got, x.reason])).toEqual([
      ['valid', 'valid', undefined],
      ['valid', null, 'invalid-output'],
    ]);
  });
});

describe('parseEvalArgs', () => {
  it('needs a known task; defaults the model and host', () => {
    expect(parseEvalArgs(['--task', 'flaky.root-cause'], {})).toEqual({
      task: 'flaky.root-cause',
      model: 'qwen3.5:9b-q8_0',
      host: 'http://127.0.0.1:11434',
    });
    expect(
      parseEvalArgs(['--task', 'flaky.categorize'], { OLLAMA_MODEL: 'llama3.2:3b' }).model,
    ).toBe('llama3.2:3b');
    expect(() => parseEvalArgs(['--task', 'nope'], {})).toThrow(
      /--task flaky\.categorize, flaky\.root-cause, risk\.rationale, report\.summary or risk\.suggest-impact/,
    );
  });

  it('refuses a host that is not localhost', () => {
    expect(() =>
      parseEvalArgs(['--task', 'flaky.categorize', '--host', 'http://10.0.0.5:11434'], {}),
    ).toThrow(/localhost/);
  });
});
