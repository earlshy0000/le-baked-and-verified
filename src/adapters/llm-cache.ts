import type { DatabaseSync } from 'node:sqlite';
import type { CacheEntry, LlmCache } from '../llm/cache.js';

/** The llm_cache table from migration 0001. A repeated key replaces the row. */
export function sqliteCache(db: DatabaseSync): LlmCache {
  const get = db.prepare('SELECT output_json FROM llm_cache WHERE key = ?');
  const set = db.prepare(`INSERT OR REPLACE INTO llm_cache
    (key, task, model, prompt_version, output_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
  return {
    get: (key) => (get.get(key) as { output_json: string } | undefined)?.output_json,
    set: (e: CacheEntry) => {
      set.run(e.key, e.task, e.model, e.promptVersion, e.outputJson, e.createdAt);
    },
  };
}
