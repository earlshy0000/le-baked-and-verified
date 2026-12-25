// Runs against a local Ollama (04 §10). Opt-in: OLLAMA_IT=1 pnpm test:it
// Model: OLLAMA_MODEL, default qwen3.5:9b-q8_0 (decisions.md "Model").
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../src/config/schema.js';
import { CONFIG_TEMPLATE } from '../../src/config/templates.js';
import { OllamaProvider } from '../../src/llm/ollama.js';
import { runTask } from '../../src/llm/run.js';
import { CATEGORY_DEFINITIONS } from '../../src/core/flaky/categorize.js';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { assessAi, renderRationale } from '../../src/cli/assess-ai.js';
import { assessProject } from '../../src/cli/assess.js';
import { auditAi } from '../../src/cli/audit-ai.js';
import { assessSuggest, renderSuggestions } from '../../src/cli/assess-suggest.js';
import { auditInput } from '../../src/cli/report.js';
import { buildAuditModel } from '../../src/core/report/model.js';
import { renderAuditMarkdown } from '../../src/adapters/report-markdown.js';

const llm = {
  ...ConfigSchema.parse(parse(CONFIG_TEMPLATE)).llm,
  model: process.env.OLLAMA_MODEL ?? 'qwen3.5:9b-q8_0',
};
const schema = z.object({
  category: z.enum([
    'timeout',
    'locator',
    'assertion',
    'network',
    'navigation',
    'test-data',
    'environment',
    'unknown',
  ]),
  confidence: z.enum(['low', 'medium', 'high']),
});
const system = [
  'You categorize Playwright test failures. Categories:',
  ...Object.entries(CATEGORY_DEFINITIONS).map(([k, v]) => `- ${k}: ${v}`),
  'Return JSON with: category, confidence.',
].join('\n');

describe.skipIf(!process.env.OLLAMA_IT)(`OllamaProvider against local ${llm.model}`, () => {
  it('is healthy, loads the model and answers in the schema', async () => {
    const provider = new OllamaProvider(llm);
    expect(await provider.health()).toMatchObject({ ok: true });

    // Unload first, so the warm-up measures a load (from disk, or from the OS file cache if
    // the model ran recently). Times are logged, not asserted: they vary run to run.
    await fetch(new URL('/api/generate', llm.host), {
      method: 'POST',
      body: JSON.stringify({ model: llm.model, keep_alive: 0 }),
    });
    const warm = await provider.warmUp();
    expect(warm).toMatchObject({ ok: true });

    const times: number[] = [];
    const answers: string[] = [];
    for (const user of [
      'page.goto: net::ERR_CONNECTION_RESET at http://localhost:3000/cart',
      "locator.click: strict mode violation: getByRole('button', { name: 'Pay' }) resolved to 2 elements",
    ]) {
      const result = await runTask(provider, {
        task: 'it.categorize',
        promptVersion: 'it',
        system,
        user,
        schema,
      });
      if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
      times.push(result.ms);
      answers.push(`${result.data.category} (${result.data.confidence})`);
    }
    const loadMs = warm.ok ? warm.ms : 0;
    console.log(
      `model ${llm.model}: warm-up (load) ${String(loadMs)} ms; answers ${times.map((t) => `${String(t)} ms`).join(', ')}; categories ${answers.join(', ')}`,
    );
  }, 300_000);
});

// flaky --ai's two tasks against the local model, on a hand-built report (synthetic errors).
describe.skipIf(!process.env.OLLAMA_IT)(`flaky tasks against local ${llm.model}`, () => {
  it('categorizes an error the rules leave unknown, and explains two flaky tests', async () => {
    const { flakyAi } = await import('../../src/cli/flaky-ai.js');
    const row = (testId: string, over: Record<string, unknown>) => ({
      testId,
      file: `tests/${testId}.spec.ts`,
      titlePath: ['checkout', testId],
      project: 'chromium',
      tier: 'P0' as const,
      runs: 60,
      flakyRuns: 3,
      flakeRate: 0.05,
      wilson: 0.017,
      status: 'investigate' as const,
      escalate: true,
      retryFlakes: 3,
      commitFlakes: 0,
      category: 'locator' as const,
      categoryCounts: { locator: 3 },
      fixHint: null,
      p50Ms: 2950,
      p95Ms: 3000,
      slow: false,
      slowTimeout: false,
      ...over,
    });
    const errors: Record<string, { status: 'failed'; message: string; stack: string | null }[]> = {
      'pays-by-card': [
        {
          status: 'failed',
          message:
            "Error: locator.click: Error: strict mode violation: getByRole('button', { name: 'Pay' }) resolved to 2 elements",
          stack: '    at tests/pays-by-card.spec.ts:12:47',
        },
      ],
      'applies-voucher': [
        {
          status: 'failed',
          message:
            'Error: page.evaluate: TypeError: Cannot read properties of undefined (reading "total")',
          stack: '    at tests/applies-voucher.spec.ts:30:15',
        },
      ],
    };
    const report = {
      escalated: [
        row('pays-by-card', {}),
        row('applies-voucher', { category: 'unknown', categoryCounts: { unknown: 3 } }),
      ],
      ranked: [],
      insufficient: [],
      suiteMedianP95Ms: 3000,
      warnings: [],
    };
    const started = Date.now();
    const { ai, warnings } = await flakyAi(report, {
      provider: new OllamaProvider(llm),
      numCtx: llm.numCtx,
      failures: (id) => errors[id] ?? [],
      source: () => Promise.resolve(null),
    });
    console.log(`flakyAi: ${String(Date.now() - started)} ms for 2 tests (3 answers)`);
    console.log(JSON.stringify(ai, null, 2));
    expect(warnings).toEqual([]);
    expect(Object.keys(ai.tests).length + ai.dropped.length).toBeGreaterThanOrEqual(2);
    expect(ai.tests['applies-voucher']?.category).toBeDefined();
  }, 300_000);
});

describe.skipIf(!process.env.OLLAMA_IT)(`risk.rationale against local ${llm.model}`, () => {
  it('explains each demo feature, grounded or replaced by the computed sentence', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'rationale-it-'));
    try {
      buildDemoRepo(join(tmp, 'repo'), new Date());
      const project = await assessProject(join(tmp, 'repo', 'bake-verify.config.yaml'));
      const before = JSON.stringify(project.assessments);
      const started = Date.now();
      const { ai, warnings } = await assessAi(project, {
        provider: new OllamaProvider(llm),
        numCtx: llm.numCtx,
      });
      console.log(`assessAi: ${String(Date.now() - started)} ms for 4 features`);
      console.log(renderRationale(project.assessments, ai));
      console.log(JSON.stringify(ai.dropped, null, 2));
      expect(warnings).toEqual([]);
      expect(JSON.stringify(project.assessments)).toBe(before);
      expect(Object.keys(ai.features).length + Object.keys(ai.computed).length).toBe(4);
      expect(Object.keys(ai.features).length).toBeGreaterThanOrEqual(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 300_000);
});

describe.skipIf(!process.env.OLLAMA_IT)(`report.summary against local ${llm.model}`, () => {
  it('adds grounded summary bullets and P0/P1 rationale to the demo audit', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'summary-it-'));
    try {
      buildDemoRepo(join(tmp, 'repo'), new Date());
      const project = await assessProject(join(tmp, 'repo', 'bake-verify.config.yaml'));
      const model = buildAuditModel(auditInput(project, new Date()));
      const before = JSON.stringify(model);
      const started = Date.now();
      const { ai, warnings } = await auditAi(project, model, {
        provider: new OllamaProvider(llm),
        numCtx: llm.numCtx,
      });
      console.log(`auditAi: ${String(Date.now() - started)} ms for 2 rationales + 1 summary`);
      const md = renderAuditMarkdown({ ...model, ai: ai.text });
      console.log(md.slice(md.indexOf('## 1.'), md.indexOf('## 4.')));
      console.log(JSON.stringify({ used: ai.text.used, dropped: ai.dropped }, null, 2));
      expect(warnings).toEqual([]);
      expect(JSON.stringify(model)).toBe(before);
      expect(ai.text.rationale).toHaveLength(2);
      expect(ai.text.summary.length).toBeGreaterThanOrEqual(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 300_000);
});

describe.skipIf(!process.env.OLLAMA_IT)(`risk.suggest-impact against local ${llm.model}`, () => {
  it('prints suggested ratings for each demo feature and changes nothing', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'suggest-it-'));
    try {
      buildDemoRepo(join(tmp, 'repo'), new Date());
      const features = readFileSync(join(tmp, 'repo', 'features.yaml'));
      const project = await assessProject(join(tmp, 'repo', 'bake-verify.config.yaml'));
      const before = JSON.stringify(project);
      const started = Date.now();
      const { ai, warnings } = await assessSuggest(project, {
        provider: new OllamaProvider(llm),
        numCtx: llm.numCtx,
      });
      console.log(`assessSuggest: ${String(Date.now() - started)} ms for 4 features`);
      console.log(renderSuggestions(project, ai));
      expect(warnings).toEqual([]);
      expect(Object.keys(ai.features)).toHaveLength(4);
      expect(JSON.stringify(project)).toBe(before);
      expect(readFileSync(join(tmp, 'repo', 'features.yaml')).equals(features)).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 300_000);
});
