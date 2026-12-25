// 04 §7.4. Keys and entries are built from redacted, trimmed prompts only (run.ts).
import { createHash } from 'node:crypto';
import { type ZodType, z } from 'zod';

export interface CacheEntry {
  key: string;
  task: string;
  model: string;
  promptVersion: string;
  outputJson: string;
  createdAt: string;
}

/** Where answers are kept; the SQLite one is src/adapters/llm-cache.ts. */
export interface LlmCache {
  get(key: string): string | undefined;
  set(entry: CacheEntry): void;
}

/** sha256 of every part that shapes the answer: change any and the cache misses. */
export function cacheKey(parts: {
  task: string;
  promptVersion: string;
  model: string;
  schema: ZodType;
  system: string;
  user: string;
}): string {
  const { task, promptVersion, model, schema, system, user } = parts;
  // A JSON array keeps the parts apart, so "a"+"bc" and "ab"+"c" differ.
  const text = JSON.stringify([task, promptVersion, model, z.toJSONSchema(schema), system, user]);
  return createHash('sha256').update(text).digest('hex');
}
