import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { ConfigSchema, type Config } from '../../src/config/schema.js';
import { CONFIG_TEMPLATE } from '../../src/config/templates.js';
import { NullProvider } from '../../src/llm/null.js';
import { OllamaProvider } from '../../src/llm/ollama.js';
import { aiStatus, cacheMode, providerFor } from '../../src/llm/select.js';

const config = (enabled = true): Config => {
  const c = ConfigSchema.parse(parse(CONFIG_TEMPLATE));
  c.llm.enabled = enabled;
  return c;
};

describe('providerFor', () => {
  it('is AI off without --ai, whatever the config says', async () => {
    const p = providerFor(config(), { ai: false });
    expect(p).toBeInstanceOf(NullProvider);
    expect(await p.health()).toEqual({ ok: false, models: [], detail: 'AI off (--no-ai)' });
  });

  it('is AI off with --ai when llm.enabled is false', async () => {
    const p = providerFor(config(false), { ai: true });
    expect(p).toBeInstanceOf(NullProvider);
    expect((await p.health()).detail).toBe('AI off (llm.enabled is false)');
  });

  it('is Ollama with --ai and llm.enabled', () => {
    expect(providerFor(config(), { ai: true })).toBeInstanceOf(OllamaProvider);
  });
});

describe('aiStatus', () => {
  it('names the model when the provider is healthy', async () => {
    const p = {
      name: 'x',
      model: 'x',
      health: () => Promise.resolve({ ok: true, models: [] }),
      generate: () => Promise.reject(new Error()),
    };
    expect(await aiStatus(p, config(), 'on')).toEqual({
      ok: true,
      line: 'AI: qwen3.5:9b-q8_0 at http://127.0.0.1:11434, cache on',
    });
  });

  it('gives the 04 §3 warning otherwise', async () => {
    expect(await aiStatus(providerFor(config(false), { ai: true }), config(false), 'on')).toEqual({
      ok: false,
      line: 'AI unavailable (AI off (llm.enabled is false)): using rule-based output',
    });
  });
});

describe('cacheMode', () => {
  it('is on by default, refresh with --no-cache, off when llm.cache is false', () => {
    const off = config();
    off.llm.cache = false;
    expect([
      cacheMode(config(), { cache: true }),
      cacheMode(config(), { cache: false }),
      cacheMode(off, { cache: true }),
      cacheMode(off, { cache: false }),
    ]).toEqual(['on', 'refresh', 'off', 'off']);
  });
});
