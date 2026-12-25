// FakeProvider (04 §3): canned answers per task, for deterministic tests. Test-only.
import type { FailReason, LlmProvider, LlmRequest, LlmResult } from '../../src/llm/provider.js';

export type CannedAnswer = { data: unknown } | { fail: FailReason; detail?: string };

export class FakeProvider implements LlmProvider {
  readonly name = 'fake';
  readonly model: string = 'fake';
  /** Every request this provider was given, as it would have reached a model. */
  readonly requests: LlmRequest<unknown>[] = [];

  constructor(private readonly answers: Record<string, CannedAnswer> = {}) {}

  health() {
    return Promise.resolve({ ok: true, models: ['fake'] });
  }

  generate<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
    this.requests.push(req);
    const answer = this.answers[req.task];
    if (answer === undefined) {
      return Promise.resolve({
        ok: false,
        reason: 'error',
        detail: `no canned answer for ${req.task}`,
      });
    }
    if ('fail' in answer) {
      return Promise.resolve({
        ok: false,
        reason: answer.fail,
        ...(answer.detail !== undefined && { detail: answer.detail }),
      });
    }
    // Validated like a real provider: a canned answer can be schema-invalid on purpose.
    const parsed = req.schema.safeParse(answer.data);
    if (!parsed.success) {
      return Promise.resolve({ ok: false, reason: 'invalid-output', detail: parsed.error.message });
    }
    return Promise.resolve({ ok: true, data: parsed.data, model: 'fake', cached: false, ms: 0 });
  }
}
