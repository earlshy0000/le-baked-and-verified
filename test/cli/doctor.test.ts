import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { openDb } from '../../src/adapters/db.js';
import { type DoctorDeps, renderDoctor, runDoctor } from '../../src/cli/doctor.js';

let tmp: string;
let repo: string;
let config: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'doctor-'));
  repo = join(tmp, 'repo');
  buildDemoRepo(repo, new Date('2026-12-21T12:00:00Z'));
  config = join(repo, 'bake-verify.config.yaml');
  setConfig((s) => s.replace('  enabled: false', '  enabled: true'));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const setConfig = (edit: (s: string) => string) => {
  writeFileSync(config, edit(readFileSync(config, 'utf8')));
};
const dbPath = () => join(repo, '.bake-verify', 'demo-shop.sqlite');

/** A local Ollama with the model pulled, answering in `answerMs`. */
function ollama(opts: { models?: string[]; answerMs?: number } = {}): typeof fetch {
  return (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.endsWith('/api/version')) return Promise.resolve(Response.json({ version: '0.40.23' }));
    if (url.endsWith('/api/tags')) {
      return Promise.resolve(
        Response.json({ models: (opts.models ?? ['qwen3.5:9b-q8_0']).map((name) => ({ name })) }),
      );
    }
    const body = JSON.parse(init?.body as string) as { messages: unknown[] };
    const content = body.messages.length === 0 ? '' : '{"ok":true}';
    return new Promise((resolve) =>
      setTimeout(
        () => {
          resolve(
            Response.json({
              message: { role: 'assistant', content },
              done: true,
              done_reason: 'stop',
            }),
          );
        },
        body.messages.length === 0 ? 0 : (opts.answerMs ?? 0),
      ),
    );
  };
}
const down = (() =>
  Promise.reject(
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
  )) as typeof fetch;

const run = (deps: Partial<DoctorDeps> = {}) =>
  runDoctor(config, { fetchFn: ollama(), nodeVersion: '24.24.0', ...deps });

describe('doctor (04 §8)', () => {
  it('passes everything on a healthy setup, in the 04 §8 order', async () => {
    const result = await run();
    expect(result.checks.map((c) => [c.name, c.status])).toEqual([
      ['node', 'PASS'],
      ['config', 'PASS'],
      ['git', 'PASS'],
      ['database', 'PASS'],
      ['ollama', 'PASS'],
      ['model', 'PASS'],
      ['generation', 'PASS'],
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.checks.find((c) => c.name === 'ollama')?.detail).toBe(
      'Ollama 0.40.23 at http://127.0.0.1:11434',
    );
    expect(result.checks.find((c) => c.name === 'generation')?.detail).toMatch(
      /^qwen3\.5:9b-q8_0 loaded in \d+ ms, answered in \d+ ms$/,
    );
  });

  it('fails on an old Node, with the fix', async () => {
    const result = await run({ nodeVersion: '22.11.0' });
    expect(result.checks[0]).toEqual({
      name: 'node',
      status: 'FAIL',
      ai: false,
      detail: 'Node 22.11.0; bake-verify needs >=24.15',
      fix: 'Install Node 24 LTS (the repo has .nvmrc: nvm use or fnm use).',
    });
    expect(result.exitCode).toBe(1);
    expect((await run({ nodeVersion: '24.15.0' })).checks[0]?.status).toBe('PASS');
    expect((await run({ nodeVersion: '24.14.9' })).checks[0]?.status).toBe('FAIL');
  });

  it('with Ollama stopped: AI checks warn, exit code stays 0', async () => {
    const result = await run({ fetchFn: down });
    expect(result.checks.filter((c) => c.ai).map((c) => [c.name, c.status])).toEqual([
      ['ollama', 'WARN'],
      ['model', 'SKIP'],
      ['generation', 'SKIP'],
    ]);
    expect(result.checks.find((c) => c.name === 'ollama')?.fix).toBe(
      'Start it with "ollama serve" or open the Ollama app.',
    );
    expect(result.exitCode).toBe(0);
  });

  it('names the pull command when the model is missing', async () => {
    const result = await run({ fetchFn: ollama({ models: ['llama3.2:3b'] }) });
    const model = result.checks.find((c) => c.name === 'model');
    expect(model).toMatchObject({ status: 'WARN', fix: 'ollama pull qwen3.5:9b-q8_0' });
    expect(result.checks.find((c) => c.name === 'generation')?.status).toBe('SKIP');
  });

  it('warns when an answer takes longer than 20 s', async () => {
    const result = await run({ fetchFn: ollama({ answerMs: 40 }), slowMs: 20 });
    expect(result.checks.find((c) => c.name === 'generation')).toMatchObject({
      status: 'WARN',
      fix: 'Answers this slow make flaky --ai take long: try a smaller model (llm.model).',
    });
  });

  it('skips the AI checks when llm.enabled is false', async () => {
    setConfig((s) => s.replace('  enabled: true', '  enabled: false'));
    const result = await run({ fetchFn: down });
    expect(result.checks.filter((c) => c.ai).every((c) => c.status === 'SKIP')).toBe(true);
    expect(result.checks.find((c) => c.name === 'ollama')?.detail).toBe(
      'AI off (llm.enabled: false)',
    );
  });

  it('warns that llm.fallbackModel is ignored', async () => {
    setConfig((s) =>
      s.replace(
        '  model: qwen3.5:9b-q8_0',
        '  model: qwen3.5:9b-q8_0\n  fallbackModel: llama3.2:3b',
      ),
    );
    const result = await run();
    expect(result.checks.find((c) => c.name === 'fallback model')).toMatchObject({
      status: 'WARN',
      detail: 'llm.fallbackModel is ignored (no fallback model since v0.3)',
    });
    expect(result.exitCode).toBe(0);
  });

  it('fails when the config is missing, and skips what needs it', async () => {
    rmSync(config);
    const result = await run();
    expect(result.checks.map((c) => [c.name, c.status])).toEqual([
      ['node', 'PASS'],
      ['config', 'FAIL'],
      ['git', 'SKIP'],
      ['database', 'SKIP'],
      ['ollama', 'SKIP'],
      ['model', 'SKIP'],
      ['generation', 'SKIP'],
    ]);
    expect(result.exitCode).toBe(1);
  });

  it('fails when project.repoPath is not a git repository', async () => {
    rmSync(join(repo, '.git'), { recursive: true, force: true });
    const result = await run();
    expect(result.checks.find((c) => c.name === 'git')).toMatchObject({
      status: 'FAIL',
      fix: 'Point project.repoPath at the app or test repository (a git checkout).',
    });
    expect(result.exitCode).toBe(1);
  });

  describe('database (never written by doctor)', () => {
    it('passes before the first ingest, without creating the file', async () => {
      expect(existsSync(dbPath())).toBe(false);
      const db = (await run()).checks.find((c) => c.name === 'database');
      expect(db).toMatchObject({ status: 'PASS' });
      expect(db?.detail).toContain('not created yet');
      expect(existsSync(dbPath())).toBe(false);
    });

    it('passes with migrations current, leaving the file as it was', async () => {
      openDb(dbPath()).close();
      const before = statSync(dbPath()).mtimeMs;
      expect((await run()).checks.find((c) => c.name === 'database')?.status).toBe('PASS');
      expect(statSync(dbPath()).mtimeMs).toBe(before);
    });

    it('warns about pending migrations (any command applies them)', async () => {
      openDb(dbPath()).close();
      const db = new DatabaseSync(dbPath());
      db.exec("DELETE FROM schema_migrations WHERE version = '0002'");
      db.close();
      expect((await run()).checks.find((c) => c.name === 'database')).toMatchObject({
        status: 'WARN',
        detail: expect.stringContaining('1 migration pending (0002)') as unknown,
      });
      const after = new DatabaseSync(dbPath(), { readOnly: true });
      expect(
        after.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = '0002'").get(),
      ).toEqual({ n: 0 });
      after.close();
    });

    it('fails for a database from a newer bake-verify', async () => {
      openDb(dbPath()).close();
      const db = new DatabaseSync(dbPath());
      db.exec(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES ('0099', '0099_future.sql', 'x')",
      );
      db.close();
      const result = await run();
      expect(result.checks.find((c) => c.name === 'database')).toMatchObject({
        status: 'FAIL',
        fix: 'Update bake-verify: this database has migration 0099, which this version does not know.',
      });
      expect(result.exitCode).toBe(1);
    });
  });

  it('leaves llm_cache empty: the generation check runs with the cache off', async () => {
    openDb(dbPath()).close();
    expect((await run()).checks.find((c) => c.name === 'generation')?.status).toBe('PASS');
    const db = new DatabaseSync(dbPath(), { readOnly: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM llm_cache').get()).toEqual({ n: 0 });
    db.close();
  });

  it('renders one line per check, with the fix under it', async () => {
    const text = renderDoctor((await run({ fetchFn: down })).checks);
    expect(text.split('\n')).toContain(
      'WARN  ollama      Ollama not reachable at http://127.0.0.1:11434',
    );
    expect(text).toContain('      fix: Start it with "ollama serve" or open the Ollama app.');
    expect(text).toContain('PASS  node        Node 24.24.0 (needs >=24.15)');
  });
});
