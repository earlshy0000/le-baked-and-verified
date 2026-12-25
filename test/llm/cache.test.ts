import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '../../src/adapters/db.js';
import { sqliteCache } from '../../src/adapters/llm-cache.js';
import { cacheKey, type CacheEntry, type LlmCache } from '../../src/llm/cache.js';
import { NullProvider } from '../../src/llm/null.js';
import type { LlmProvider, LlmRequest, LlmResult } from '../../src/llm/provider.js';
import { runTask } from '../../src/llm/run.js';
import { FakeProvider } from './fake.js';

const schema = z.object({ category: z.enum(['network', 'unknown']) });
const parts = {
  task: 'flaky.categorize',
  promptVersion: 'v1',
  model: 'qwen3.5:9b-q8_0',
  schema,
  system: 'Classify.',
  user: 'net::ERR_CONNECTION_RESET',
};

describe('cacheKey', () => {
  it('is a sha256 hex, the same for the same parts', () => {
    expect(cacheKey(parts)).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheKey({ ...parts })).toBe(cacheKey(parts));
  });

  it.each([
    ['task', { task: 'flaky.root-cause' }],
    ['promptVersion', { promptVersion: 'v2' }],
    ['model', { model: 'qwen3.5:latest' }],
    ['schema', { schema: z.object({ category: z.enum(['network', 'unknown', 'timeout']) }) }],
    ['system', { system: 'Classify!' }],
    ['user', { user: 'net::ERR_CONNECTION_REFUSED' }],
  ])('changes when %s changes', (_name, change) => {
    expect(cacheKey({ ...parts, ...change })).not.toBe(cacheKey(parts));
  });

  it('keeps the parts apart: "a"+"bc" is not "ab"+"c"', () => {
    expect(cacheKey({ ...parts, system: 'a', user: 'bc' })).not.toBe(
      cacheKey({ ...parts, system: 'ab', user: 'c' }),
    );
  });
});

/** An in-memory cache that records what was stored. */
function memoryCache(): LlmCache & { rows: Map<string, CacheEntry> } {
  const rows = new Map<string, CacheEntry>();
  return { rows, get: (key) => rows.get(key)?.outputJson, set: (e) => void rows.set(e.key, e) };
}

const req = (user = 'net::ERR_CONNECTION_RESET') => ({
  task: 'flaky.categorize',
  promptVersion: 'v1',
  system: 'Classify.',
  user,
  schema,
});
const network = { 'flaky.categorize': { data: { category: 'network' } } };

describe('runTask with a cache', () => {
  it('asks once, then answers from the cache with cached: true', async () => {
    const fake = new FakeProvider(network);
    const cache = memoryCache();
    expect(await runTask(fake, req(), { cache })).toMatchObject({ ok: true, cached: false });
    expect(await runTask(fake, req(), { cache })).toEqual({
      ok: true,
      data: { category: 'network' },
      model: 'fake',
      cached: true,
      ms: 0,
    });
    expect(fake.requests).toHaveLength(1);
    expect([...cache.rows.values()]).toEqual([
      {
        key: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
        task: 'flaky.categorize',
        model: 'fake',
        promptVersion: 'v1',
        outputJson: '{"category":"network"}',
        createdAt: expect.any(String) as unknown,
      },
    ]);
  });

  it('never stores a failure', async () => {
    const cache = memoryCache();
    await runTask(new FakeProvider({ 'flaky.categorize': { fail: 'timeout' } }), req(), { cache });
    await runTask(
      new FakeProvider({ 'flaky.categorize': { data: { category: 'cosmic' } } }),
      req(),
      {
        cache,
      },
    );
    expect(cache.rows.size).toBe(0);
    const fake = new FakeProvider(network);
    expect(await runTask(fake, req(), { cache })).toMatchObject({ ok: true, cached: false });
  });

  it('misses for a different prompt version or model', async () => {
    const cache = memoryCache();
    const fake = new FakeProvider(network);
    await runTask(fake, req(), { cache });
    await runTask(fake, { ...req(), promptVersion: 'v2' }, { cache });
    const other: LlmProvider = Object.assign(new FakeProvider(network), { model: 'other' });
    expect(await runTask(other, req(), { cache })).toMatchObject({ cached: false });
    expect(fake.requests).toHaveLength(2);
    expect(cache.rows.size).toBe(3);
  });

  it('treats a stored answer that fails the schema now as a miss, and replaces it', async () => {
    const cache = memoryCache();
    const fake = new FakeProvider(network);
    await runTask(fake, req(), { cache });
    const [key] = [...cache.rows.keys()];
    if (key === undefined) throw new Error('expected a row');
    cache.rows.set(key, {
      ...(cache.rows.get(key) as CacheEntry),
      outputJson: '{"category":"old"}',
    });
    expect(await runTask(fake, req(), { cache })).toMatchObject({ ok: true, cached: false });
    expect(cache.rows.get(key)?.outputJson).toBe('{"category":"network"}');
  });

  it('refresh (--no-cache) asks again and replaces the stored answer', async () => {
    const cache = memoryCache();
    await runTask(new FakeProvider(network), req(), { cache });
    const fresh = new FakeProvider({ 'flaky.categorize': { data: { category: 'unknown' } } });
    expect(await runTask(fresh, req(), { cache, cacheMode: 'refresh' })).toMatchObject({
      data: { category: 'unknown' },
      cached: false,
    });
    expect([...cache.rows.values()].map((r) => r.outputJson)).toEqual(['{"category":"unknown"}']);
  });

  it("cacheMode 'off' neither reads nor writes the cache (doctor)", async () => {
    const cache = memoryCache();
    await runTask(new FakeProvider(network), req(), { cache });
    const fresh = new FakeProvider({ 'flaky.categorize': { data: { category: 'unknown' } } });
    expect(await runTask(fresh, req(), { cache, cacheMode: 'off' })).toMatchObject({
      data: { category: 'unknown' },
      cached: false,
    });
    expect(fresh.requests).toHaveLength(1);
    expect([...cache.rows.values()].map((r) => r.outputJson)).toEqual(['{"category":"network"}']);
  });

  it('still returns the answer when saving it fails', async () => {
    const cache: LlmCache = {
      get: () => undefined,
      set: () => {
        throw new Error('database is locked');
      },
    };
    expect(await runTask(new FakeProvider(network), req(), { cache })).toMatchObject({ ok: true });
  });

  it('never reaches the cache with AI off', async () => {
    const cache: LlmCache = {
      get: () => {
        throw new Error('read');
      },
      set: () => {
        throw new Error('write');
      },
    };
    expect(await runTask(new NullProvider(), req(), { cache })).toEqual({
      ok: false,
      reason: 'disabled',
    });
  });
});

describe('sqliteCache (llm_cache from 0001)', () => {
  let tmp: string;
  let db: DatabaseSync;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'llm-cache-'));
    db = openDb(join(tmp, 'db.sqlite'));
  });
  afterEach(() => {
    db.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('stores only the redacted text: no raw email, phone or token anywhere in the row', async () => {
    // Echoes its prompt into the answer, like a model quoting the error back.
    const echo: LlmProvider = {
      name: 'echo',
      model: 'echo-model',
      health: () => Promise.resolve({ ok: true, models: [] }),
      generate: <T>(r: LlmRequest<T>): Promise<LlmResult<T>> => {
        const parsed = r.schema.safeParse({ text: r.user });
        return Promise.resolve(
          parsed.success
            ? { ok: true, data: parsed.data, model: 'echo-model', cached: false, ms: 1 }
            : { ok: false, reason: 'invalid-output' },
        );
      },
    };
    const raw = 'POST /api/otp failed for goku@example.org, 09171234567, token=abc123';
    const textSchema = z.object({ text: z.string() });
    const task = { task: 'echo', promptVersion: 'v1', system: 's', user: raw, schema: textSchema };
    const cache = sqliteCache(db);
    await runTask(echo, task, { cache });
    const rows = db.prepare('SELECT * FROM llm_cache').all();
    expect(rows).toHaveLength(1);
    const stored = JSON.stringify(rows);
    for (const secret of ['goku@example.org', '09171234567', 'abc123'])
      expect(stored).not.toContain(secret);
    expect(stored).toContain('<email>');
    expect(rows[0]).toMatchObject({ task: 'echo', model: 'echo-model', prompt_version: 'v1' });
    expect(await runTask(echo, task, { cache })).toMatchObject({ ok: true, cached: true });
  });

  it('builds the key from the redacted text: prompts differing only in an email share one row', async () => {
    const fake = new FakeProvider(network);
    const cache = sqliteCache(db);
    const at = (email: string) =>
      req(`POST /api/cart failed for ${email}: net::ERR_CONNECTION_RESET`);
    expect(await runTask(fake, at('goku@example.org'), { cache })).toMatchObject({ cached: false });
    expect(await runTask(fake, at('vegeta@example.org'), { cache })).toMatchObject({
      cached: true,
    });
    expect(fake.requests).toHaveLength(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM llm_cache').get()).toEqual({ n: 1 });
  });

  it('replaces a row with the same key', () => {
    const cache = sqliteCache(db);
    const entry = {
      key: 'k',
      task: 't',
      model: 'm',
      promptVersion: 'v1',
      outputJson: '1',
      createdAt: 'x',
    };
    cache.set(entry);
    cache.set({ ...entry, outputJson: '2' });
    expect(cache.get('k')).toBe('2');
    expect(cache.get('missing')).toBeUndefined();
  });
});
