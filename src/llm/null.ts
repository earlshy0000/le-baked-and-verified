import type { LlmProvider, LlmResult } from './provider.js';

/** AI off (--no-ai, llm.enabled false, CI): every task uses its rule-based fallback. */
export class NullProvider implements LlmProvider {
  readonly name = 'none';
  readonly model = 'none';

  constructor(private readonly detail = 'AI off') {}

  health() {
    return Promise.resolve({ ok: false, models: [], detail: this.detail });
  }

  generate<T>(): Promise<LlmResult<T>> {
    return Promise.resolve({ ok: false, reason: 'disabled' });
  }
}
