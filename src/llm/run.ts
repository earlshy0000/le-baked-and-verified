import type { ZodType } from 'zod';
import { cacheKey, type LlmCache } from './cache.js';
import type { LlmProvider, LlmResult } from './provider.js';

export type CacheMode = 'on' | 'refresh' | 'off';
import { type Redacted, redact, truncate } from './redact.js';

export interface TaskRequest<T> {
  task: string;
  promptVersion: string;
  system: string;
  user: string;
  schema: ZodType<T>;
}

export interface RunOptions {
  redactDomains?: readonly string[];
  maxInputChars?: number;
  /** No cache: llm.cache false. */
  cache?: LlmCache;
  /**
   * on (default): read and save. refresh (--no-cache): ask again, replace the stored answer.
   * off (doctor): neither read nor save.
   */
  cacheMode?: CacheMode;
}

/**
 * The only way to reach a provider (decisions.md "Redaction before any provider"): redacts the
 * system and user prompts, trims the user prompt, and only then looks up or stores the answer
 * (decisions.md "LLM cache"), so raw text is never hashed or stored. Never throws; callers use
 * the task's fallback on any failure (04 §3).
 */
export async function runTask<T>(
  provider: LlmProvider,
  req: TaskRequest<T>,
  opts: RunOptions = {},
): Promise<LlmResult<T>> {
  try {
    const { system, user } = preparePrompts(req, opts);
    // AI off never reads stored AI answers.
    const mode = opts.cacheMode ?? 'on';
    const cache = provider.name === 'none' || mode === 'off' ? undefined : opts.cache;
    const key = cache && cacheKey({ ...req, model: provider.model, system, user });
    if (cache && key && mode === 'on') {
      const hit = fromCache(cache.get(key), req.schema);
      if (hit !== undefined)
        return { ok: true, data: hit, model: provider.model, cached: true, ms: 0 };
    }
    const result = await provider.generate({ ...req, system, user });
    if (result.ok && cache && key) {
      try {
        cache.set({
          key,
          task: req.task,
          model: result.model,
          promptVersion: req.promptVersion,
          outputJson: JSON.stringify(result.data),
          createdAt: new Date().toISOString(),
        });
      } catch {
        // A cache that cannot be written costs a later call, not this answer.
      }
    }
    return result;
  } catch (err) {
    return { ok: false, reason: 'error', detail: err instanceof Error ? err.message : String(err) };
  }
}

/** The prompts exactly as the provider gets them: redacted, the user prompt trimmed. */
export function preparePrompts(
  req: { system: string; user: string },
  opts: Pick<RunOptions, 'redactDomains' | 'maxInputChars'> = {},
): { system: Redacted; user: Redacted } {
  const domains = opts.redactDomains ?? [];
  return {
    system: redact(req.system, domains),
    user: truncate(redact(req.user, domains), opts.maxInputChars ?? 12_000),
  };
}

/** A stored answer counts only if it still passes the task schema. */
function fromCache<T>(json: string | undefined, schema: ZodType<T>): T | undefined {
  if (json === undefined) return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
