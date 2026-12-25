import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { buildDemoResults } from '../../scripts/demo-results.js';
import { openDb } from '../../src/adapters/db.js';
import { sqliteCache } from '../../src/adapters/llm-cache.js';
import type { FailureInput } from '../../src/adapters/results-db.js';
import { type FlakyAiDeps, flakyAi } from '../../src/cli/flaky-ai.js';
import { flakyProject, renderFlakyReport } from '../../src/cli/flaky.js';
import { ingestPaths } from '../../src/cli/ingest.js';
import type { FlakyReport, FlakyTestReport } from '../../src/core/flaky/analyze.js';
import { FakeProvider, type CannedAnswer } from '../llm/fake.js';

function row(id: string, over: Partial<FlakyTestReport> = {}): FlakyTestReport {
  return {
    testId: id,
    file: `tests/${id}.spec.ts`,
    titlePath: ['suite', id],
    project: 'chromium',
    tier: 'P1',
    runs: 20,
    flakyRuns: 2,
    flakeRate: 0.1,
    wilson: 0.028,
    status: 'quarantine',
    escalate: false,
    retryFlakes: 2,
    commitFlakes: 0,
    category: 'locator',
    categoryCounts: { locator: 2 },
    fixHint: 'hint',
    p50Ms: 1000,
    p95Ms: 2000,
    slow: false,
    slowTimeout: false,
    ...over,
  };
}

function report(): FlakyReport {
  return {
    escalated: [row('p0', { tier: 'P0', status: 'investigate', escalate: true, flakeRate: 0.05 })],
    ranked: [
      row('inv1', { status: 'investigate', flakeRate: 0.05 }),
      row('q1'),
      ...Array.from({ length: 10 }, (_, i) => row(`q${String(i + 2)}`)),
      row('odd', { category: 'unknown', categoryCounts: { unknown: 2 } }),
      row('calm', { status: 'stable', flakyRuns: 0, flakeRate: 0 }),
    ],
    insufficient: [],
    suiteMedianP95Ms: 2000,
    warnings: [],
  };
}

const ROOT_CAUSE: CannedAnswer = {
  data: {
    likelyCause: 'unstable-locator',
    explanation: 'The locator matches more than one element.',
    suggestedFix: 'Use getByRole with an exact name.',
    evidence: ['strict mode violation'],
    confidence: 'medium',
  },
};
const answers = (over: Record<string, CannedAnswer> = {}) => ({
  'flaky.categorize': { data: { category: 'network', confidence: 'medium' } },
  'flaky.root-cause': ROOT_CAUSE,
  ...over,
});
const failures = (testId: string): FailureInput[] =>
  testId === 'odd'
    ? [
        { status: 'timedOut', message: 'Test timeout of 30000ms exceeded.', stack: null },
        { status: 'failed', message: 'Error: socket closed by the weird proxy', stack: null },
      ]
    : [{ status: 'failed', message: 'Error: strict mode violation: 2 elements', stack: null }];

const deps = (provider: FakeProvider, over: Partial<FlakyAiDeps> = {}): FlakyAiDeps => ({
  provider,
  numCtx: 8192,
  failures,
  source: () => Promise.resolve(null),
  ...over,
});
const rootCauseTests = (fake: FakeProvider) =>
  fake.requests
    .filter((r) => r.task === 'flaky.root-cause')
    .map((r) => /\(tests\/(\w+)\.spec/.exec(r.user)?.[1]);

describe('flakyAi', () => {
  it('analyses escalated, then quarantine, then investigate tests, at most 10', async () => {
    const fake = new FakeProvider(answers());
    const progress: string[] = [];
    const { ai, warnings } = await flakyAi(
      report(),
      deps(fake, {
        onProgress: (done, total) => progress.push(`${String(done)}/${String(total)}`),
      }),
    );
    expect(rootCauseTests(fake)).toEqual([
      'p0',
      'q1',
      'q2',
      'q3',
      'q4',
      'q5',
      'q6',
      'q7',
      'q8',
      'q9',
    ]);
    expect(ai.notAnalysed).toBe(4);
    expect(progress).toEqual(Array.from({ length: 10 }, (_, i) => `${String(i + 1)}/10`));
    expect(warnings).toEqual([]);
    expect(ai.model).toBe('fake');
    expect(ai.promptVersions).toEqual({ 'flaky.categorize': 'v1', 'flaky.root-cause': 'v2' });
    expect(ai.tests.p0?.rootCause).toEqual(ROOT_CAUSE.data);
  });

  it('asks for a category only for tests the rules left unknown, with their newest unknown error', async () => {
    const r = report();
    r.ranked = r.ranked.filter((t) => ['odd', 'q1'].includes(t.testId));
    const fake = new FakeProvider(answers());
    const { ai } = await flakyAi(r, deps(fake));
    const asked = fake.requests.filter((q) => q.task === 'flaky.categorize');
    expect(asked).toHaveLength(1);
    expect(asked[0]?.user).toContain('weird proxy');
    expect(ai.tests.odd?.category).toEqual({ category: 'network', confidence: 'medium' });
    expect(ai.tests.q1?.category).toBeUndefined();
  });

  it('stops asking after unreachable, with one warning', async () => {
    const fake = new FakeProvider(
      answers({ 'flaky.root-cause': { fail: 'unreachable', detail: 'Ollama down' } }),
    );
    const { ai, warnings } = await flakyAi(report(), deps(fake));
    expect(fake.requests).toHaveLength(1);
    expect(warnings).toEqual([
      'AI unavailable (unreachable: Ollama down): using rule-based output',
    ]);
    expect(ai.tests).toEqual({});
  });

  it('keeps going after timeouts and sums the failures in one line', async () => {
    const r = report();
    r.ranked = r.ranked.slice(0, 2);
    const fake = new FakeProvider(answers({ 'flaky.root-cause': { fail: 'timeout' } }));
    const { warnings } = await flakyAi(r, deps(fake));
    expect(fake.requests).toHaveLength(3);
    expect(warnings).toEqual([
      'AI: 3 of 3 answers failed (timeout 3); rule-based output for those',
    ]);
  });

  it('drops a root cause that contradicts a computed value, and counts it', async () => {
    const r = report();
    r.ranked = [];
    const bad: CannedAnswer = {
      data: {
        ...(ROOT_CAUSE as { data: object }).data,
        explanation: 'It fails in 50% of runs.',
      },
    };
    const { ai } = await flakyAi(r, deps(new FakeProvider(answers({ 'flaky.root-cause': bad }))));
    expect(ai.tests.p0?.rootCause).toBeUndefined();
    expect(ai.dropped).toEqual([
      { testId: 'p0', reason: 'rate 50% does not match the computed rate 5.0%' },
    ]);
  });

  it('never changes the computed report', async () => {
    const r = report();
    const before = structuredClone(r);
    await flakyAi(r, deps(new FakeProvider(answers())));
    expect(r).toEqual(before);
  });

  it('keeps a root cause whose fix names a new timeout value', async () => {
    const r = report();
    r.ranked = [];
    const ok: CannedAnswer = {
      data: {
        ...(ROOT_CAUSE as { data: object }).data,
        suggestedFix: 'Raise the timeout to 60000ms.',
      },
    };
    const { ai } = await flakyAi(r, deps(new FakeProvider(answers({ 'flaky.root-cause': ok }))));
    expect(ai.tests.p0?.rootCause?.suggestedFix).toBe('Raise the timeout to 60000ms.');
    expect(ai.dropped).toEqual([]);
  });

  // decisions.md "Prompt budget": 3 characters per token, so Ollama never cuts the prompt's start.
  it('keeps each prompt within numCtx × 0.6 × 3 characters, system prompt included', async () => {
    const r = report();
    r.ranked = [];
    const fake = new FakeProvider(answers());
    await flakyAi(
      r,
      deps(fake, { numCtx: 2048, source: () => Promise.resolve('x'.repeat(50_000)) }),
    );
    const [q] = fake.requests;
    if (!q) throw new Error('expected a request');
    // + the "\n…[truncated]" line.
    expect(q.system.length + q.user.length).toBeLessThanOrEqual(Math.floor(2048 * 0.6 * 3) + 13);
    expect(q.user).toContain('--- error 1 ---');
    expect(q.user.endsWith('…[truncated]')).toBe(true);
  });

  it('puts the test source last in the prompt', async () => {
    const r = report();
    r.ranked = [];
    const fake = new FakeProvider(answers());
    await flakyAi(r, deps(fake, { source: () => Promise.resolve("test('p0', async () => {});") }));
    expect(fake.requests[0]?.user.endsWith("test('p0', async () => {});\n```")).toBe(true);
  });

  describe('with the SQLite cache', () => {
    let tmp: string;
    let db: DatabaseSync;
    beforeEach(() => {
      tmp = mkdtempSync(join(tmpdir(), 'flaky-ai-cache-'));
      db = openDb(join(tmp, 'db.sqlite'));
    });
    afterEach(() => {
      db.close();
      rmSync(tmp, { recursive: true, force: true });
    });

    it('answers a second run from the cache', async () => {
      const fake = new FakeProvider(answers());
      const first = await flakyAi(report(), deps(fake, { cache: sqliteCache(db) }));
      const asked = fake.requests.length;
      const second = await flakyAi(report(), deps(fake, { cache: sqliteCache(db) }));
      expect(fake.requests).toHaveLength(asked);
      expect(second.ai).toEqual(first.ai);
    });
  });
});

describe('renderFlakyReport with AI', () => {
  const base = (): FlakyReport => {
    const r = report();
    r.ranked = r.ranked.filter((t) => ['odd', 'q1'].includes(t.testId));
    return r;
  };

  it('is the same as before without AI', () => {
    expect(renderFlakyReport(base(), 5, null)).toBe(renderFlakyReport(base(), 5));
  });

  it('marks AI categories and lists the AI-assisted notes', async () => {
    const { ai } = await flakyAi(base(), deps(new FakeProvider(answers())));
    const text = renderFlakyReport(base(), 5, ai);
    expect(text).toMatch(/network \(AI\)\s+2\.0s\s+tests\/odd\.spec\.ts/);
    expect(text).toContain('  network (AI): Check the backend');
    expect(text).toContain(
      [
        'AI-assisted notes (fake, flaky.root-cause v2): review before sharing',
        '  tests/p0.spec.ts › suite › p0 [chromium]',
        '    likely cause: unstable-locator (medium)',
        '    The locator matches more than one element.',
        '    fix: Use getByRole with an exact name.',
      ].join('\n'),
    );
  });

  it('shows a low-confidence category as a guess, without its fix hint', async () => {
    const fake = new FakeProvider(
      answers({ 'flaky.categorize': { data: { category: 'network', confidence: 'low' } } }),
    );
    const { ai } = await flakyAi(base(), deps(fake));
    const text = renderFlakyReport(base(), 5, ai);
    expect(text).toContain('unknown (AI guess: network)');
    expect(text).not.toContain('network (AI):');
  });

  it('says how many notes were dropped and how many tests were not analysed', () => {
    const text = renderFlakyReport(base(), 5, {
      model: 'fake',
      promptVersions: { 'flaky.categorize': 'v1', 'flaky.root-cause': 'v2' },
      tests: {},
      dropped: [{ testId: 'q1', reason: 'rate 50% does not match the computed rate 10.0%' }],
      notAnalysed: 3,
    });
    expect(text).toContain(
      'AI notes dropped: 1 (a rate, count or tier that contradicts the computed results)',
    );
    expect(text).toContain('Not analysed by AI (limit 10): 3 tests');
  });
});

// flaky --ai end to end, with Ollama's HTTP answers mocked.
describe('flakyProject with --ai', () => {
  const NOW = new Date('2026-12-21T12:00:00Z');
  let tmp: string;
  let config: string;
  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'flaky-ai-e2e-'));
    const repo = join(tmp, 'repo');
    buildDemoRepo(repo, NOW);
    config = join(repo, 'bake-verify.config.yaml');
    writeFileSync(
      config,
      readFileSync(config, 'utf8').replace('  enabled: false', '  enabled: true'),
    );
    await ingestPaths(config, buildDemoResults(repo, NOW), { env: {} });
  });
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  const ollama = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.endsWith('/api/tags'))
      return Promise.resolve(Response.json({ models: [{ name: 'qwen3.5:9b-q8_0' }] }));
    const body = JSON.parse(init?.body as string) as { messages: { content: string }[] };
    const content =
      body.messages.length === 0
        ? ''
        : JSON.stringify({
            likelyCause: 'unknown',
            explanation: 'Not enough evidence.',
            suggestedFix: 'Inspect the trace.',
            evidence: [],
            confidence: 'low',
          });
    return Promise.resolve(
      Response.json({ message: { role: 'assistant', content }, done: true, done_reason: 'stop' }),
    );
  };

  it('adds AI notes for the 3 flaky demo tests and leaves the report as it was', async () => {
    const plain = await flakyProject(config, {}, NOW);
    const withAi = await flakyProject(config, { ai: true }, NOW, ollama);
    expect(withAi.report).toEqual(plain.report);
    expect(withAi.aiStatus).toBe('AI: qwen3.5:9b-q8_0 at http://127.0.0.1:11434, cache on');
    expect(Object.keys(withAi.ai?.tests ?? {})).toHaveLength(3);
    expect(withAi.ai?.model).toBe('qwen3.5:9b-q8_0');
    if (!withAi.report) throw new Error('expected a report');
    expect(renderFlakyReport(withAi.report, 5, withAi.ai)).toContain('likely cause: unknown (low)');
  });
});
