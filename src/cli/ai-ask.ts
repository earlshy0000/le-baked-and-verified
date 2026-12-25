// One task call at a time for the --ai commands (04 §3, §7.2): failures are counted, and a
// failure that will not get better during this run stops asking (decisions.md).
import type { LlmCache } from '../llm/cache.js';
import type { FailReason, LlmProvider } from '../llm/provider.js';
import { type CacheMode, runTask } from '../llm/run.js';

const STOP = new Set<FailReason>(['unreachable', 'model-missing', 'disabled']);

export interface AskDeps {
  provider: LlmProvider;
  cache?: LlmCache;
  cacheMode?: CacheMode;
  redactDomains?: readonly string[];
}

export function asker(deps: AskDeps) {
  const failed = new Map<FailReason, number>();
  let asked = 0;
  const state: { stop: string | null } = { stop: null };
  const opts = {
    redactDomains: deps.redactDomains ?? [],
    ...(deps.cache && { cache: deps.cache }),
    cacheMode: deps.cacheMode ?? 'on',
  };

  /** The answer, or null on failure (counted, or stopping the run). */
  const ask = async <T>(
    req: Parameters<typeof runTask<T>>[1],
    maxInputChars: number,
  ): Promise<T | null> => {
    asked++;
    const result = await runTask(deps.provider, req, { ...opts, maxInputChars });
    if (result.ok) return result.data;
    if (STOP.has(result.reason)) {
      state.stop = `AI unavailable (${result.reason}${result.detail ? `: ${result.detail}` : ''}): using rule-based output`;
    } else {
      failed.set(result.reason, (failed.get(result.reason) ?? 0) + 1);
    }
    return null;
  };

  const warnings = (): string[] => {
    const out: string[] = [];
    if (state.stop !== null) out.push(state.stop);
    const failures = [...failed.values()].reduce((a, b) => a + b, 0);
    if (failures > 0) {
      const kinds = [...failed].map(([reason, n]) => `${reason} ${String(n)}`).join(', ');
      out.push(
        `AI: ${String(failures)} of ${String(asked)} answers failed (${kinds}); rule-based output for those`,
      );
    }
    return out;
  };

  return { ask, stopped: () => state.stop !== null, warnings, opts };
}
