// 04 §3. Callers go through runTask (run.ts), which redacts and trims, never a provider directly.
import type { ZodType } from 'zod';
import type { Redacted } from './redact.js';

export interface LlmRequest<T> {
  task: string; // e.g. 'flaky.root-cause'
  promptVersion: string; // goes into the cache key
  system: Redacted;
  user: Redacted;
  schema: ZodType<T>;
}

export type FailReason =
  'disabled' | 'unreachable' | 'model-missing' | 'timeout' | 'invalid-output' | 'error';

export type LlmResult<T> =
  | { ok: true; data: T; model: string; cached: boolean; ms: number }
  | { ok: false; reason: FailReason; detail?: string };

export interface LlmProvider {
  readonly name: string;
  /** Goes into the cache key; 'none' for AI off. */
  readonly model: string;
  health(): Promise<{ ok: boolean; models: string[]; detail?: string }>;
  generate<T>(req: LlmRequest<T>): Promise<LlmResult<T>>;
}
