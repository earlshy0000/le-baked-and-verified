import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { buildDemoResults } from '../../scripts/demo-results.js';
import { flakyProject } from '../../src/cli/flaky.js';
import { ingestPaths } from '../../src/cli/ingest.js';

const NOW = new Date('2026-12-21T12:00:00Z');
let tmp: string;
let config: string;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'flaky-ai-'));
  const repo = join(tmp, 'repo');
  buildDemoRepo(repo, NOW);
  config = join(repo, 'bake-verify.config.yaml');
  // The demo ships with AI off (CI); these tests turn it on, with fetch mocked.
  writeFileSync(
    config,
    readFileSync(config, 'utf8').replace('  enabled: false', '  enabled: true'),
  );
  await ingestPaths(config, buildDemoResults(repo, NOW), { env: {} });
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const refused = () =>
  Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));

describe('flaky --ai (v0.3 item 2: provider selection only)', () => {
  it('with llm.enabled false: says AI is off, calls nothing', async () => {
    writeFileSync(
      config,
      readFileSync(config, 'utf8').replace('  enabled: true', '  enabled: false'),
    );
    const fetchFn = vi.fn(refused);
    try {
      const result = await flakyProject(config, { ai: true }, NOW, fetchFn);
      expect(result.warnings.at(-1)).toEqual({
        message: 'AI unavailable (AI off (llm.enabled is false)): using rule-based output',
      });
      expect(fetchFn).not.toHaveBeenCalled();
    } finally {
      writeFileSync(
        config,
        readFileSync(config, 'utf8').replace('  enabled: false', '  enabled: true'),
      );
    }
  });

  it('with Ollama stopped: one warning, the same report, nothing thrown', async () => {
    const plain = await flakyProject(config, {}, NOW);
    const fetchFn = vi.fn(refused);
    const withAi = await flakyProject(config, { ai: true }, NOW, fetchFn);
    expect(withAi.warnings).toEqual([
      ...plain.warnings,
      {
        message:
          'AI unavailable (Ollama not reachable at http://127.0.0.1:11434: start it with "ollama serve" or open the Ollama app): using rule-based output',
      },
    ]);
    expect(withAi.aiStatus).toBeNull();
    expect(withAi.ai).toBeNull();
    expect(withAi.report).toEqual(plain.report);
  });

  it('with Ollama up: names the model', async () => {
    const fetchFn = vi.fn(() =>
      Promise.resolve(Response.json({ models: [{ name: 'qwen3.5:9b-q8_0' }] })),
    );
    expect((await flakyProject(config, { ai: true }, NOW, fetchFn)).aiStatus).toBe(
      'AI: qwen3.5:9b-q8_0 at http://127.0.0.1:11434, cache on',
    );
    expect((await flakyProject(config, { ai: true, cache: false }, NOW, fetchFn)).aiStatus).toBe(
      'AI: qwen3.5:9b-q8_0 at http://127.0.0.1:11434, cache refresh',
    );
  });

  it('without --ai, or with --no-ai, never calls Ollama', async () => {
    const fetchFn = vi.fn(refused);
    await flakyProject(config, {}, NOW, fetchFn);
    await flakyProject(config, { ai: false }, NOW, fetchFn);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
