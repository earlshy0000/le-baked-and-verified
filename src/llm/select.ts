import type { Config } from '../config/schema.js';
import { NullProvider } from './null.js';
import { OllamaProvider } from './ollama.js';
import type { LlmProvider } from './provider.js';
import type { CacheMode } from './run.js';

/** AI runs only with --ai and llm.enabled (decisions.md "AI flags"). */
export function providerFor(
  config: Config,
  opts: { ai: boolean },
  fetchFn: typeof fetch = fetch,
): LlmProvider {
  if (!opts.ai) return new NullProvider('AI off (--no-ai)');
  if (!config.llm.enabled) return new NullProvider('AI off (llm.enabled is false)');
  return new OllamaProvider(config.llm, fetchFn);
}

/** llm.cache false turns the cache off; --no-cache asks again but still saves (decisions.md). */
export function cacheMode(config: Config, opts: { cache: boolean }): CacheMode {
  if (!config.llm.cache) return 'off';
  return opts.cache ? 'on' : 'refresh';
}

/** The one line a command prints about AI (04 §3). */
export async function aiStatus(
  provider: LlmProvider,
  config: Config,
  cache: CacheMode,
): Promise<{ ok: boolean; line: string }> {
  const h = await provider.health();
  return h.ok
    ? { ok: true, line: `AI: ${config.llm.model} at ${config.llm.host}, cache ${cache}` }
    : { ok: false, line: `AI unavailable (${h.detail ?? 'unknown'}): using rule-based output` };
}
