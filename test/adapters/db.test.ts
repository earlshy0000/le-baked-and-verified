import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate, MIGRATIONS_DIR, openDb, resolveDbPath } from '../../src/adapters/db.js';
import { parseConfig } from '../../src/config/schema.js';
import { CONFIG_TEMPLATE } from '../../src/config/templates.js';
import { BakeVerifyError } from '../../src/errors.js';

let tmp: string;
let db: DatabaseSync | undefined;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bake-verify-db-'));
});
afterEach(() => {
  db?.close();
  db = undefined;
  rmSync(tmp, { recursive: true, force: true });
});

const names = (sql: string): string[] =>
  ((db?.prepare(sql).all() ?? []) as { name: string }[]).map((r) => r.name);
const versions = (): string[] =>
  (
    (db?.prepare('SELECT version FROM schema_migrations ORDER BY version').all() ?? []) as {
      version: string;
    }[]
  ).map((r) => r.version);

function migrationsDir(files: Record<string, string>): string {
  const dir = join(tmp, 'migrations');
  mkdirSync(dir, { recursive: true });
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
}

function errorOf(fn: () => unknown): BakeVerifyError {
  try {
    fn();
  } catch (err) {
    if (err instanceof BakeVerifyError) return err;
    throw err;
  }
  throw new Error('expected a BakeVerifyError');
}

describe('0002 on a database that already has 0001 and results', () => {
  it('adds expected_status (default passed), annotations and meta_started_at', () => {
    const only1 = join(tmp, 'only-0001');
    mkdirSync(only1);
    writeFileSync(
      join(only1, '0001_initial.sql'),
      readFileSync(join(MIGRATIONS_DIR, '0001_initial.sql'), 'utf8'),
    );
    const path = join(tmp, 'old.sqlite');
    const old = openDb(path, { migrationsDir: only1 });
    old.exec(`INSERT INTO test_run (id, source) VALUES ('r1', 'playwright-json');
      INSERT INTO test_case (id, file, title_path, project, tags) VALUES ('t1', 'tests/a.spec.ts', '["a"]', 'desktop', '[]');
      INSERT INTO test_result (run_id, test_id, attempt, status) VALUES ('r1', 't1', 0, 'failed');`);
    old.close();

    db = openDb(path);
    expect(versions()).toEqual(['0001', '0002']);
    expect(db.prepare('SELECT status, expected_status FROM test_result').all()).toEqual([
      { status: 'failed', expected_status: 'passed' },
    ]);
    expect(db.prepare('SELECT annotations, meta_started_at FROM test_case').all()).toEqual([
      { annotations: '[]', meta_started_at: null },
    ]);
    expect(() =>
      db
        ?.prepare(
          "INSERT INTO test_result (run_id, test_id, attempt, status, expected_status) VALUES ('r1', 't1', 1, 'passed', 'flaky')",
        )
        .run(),
    ).toThrow(/CHECK/);
  });
});

describe('concurrent migration (decisions.md "Migration race")', () => {
  it('lets 4 processes apply new migrations to one database, each version once', () => {
    const path = join(tmp, 'race.sqlite');
    const dir = join(tmp, 'race-migrations');
    mkdirSync(dir);
    // An existing database (schema_migrations already there) gets new migrations, as after an
    // upgrade. 0001 computes for a few hundred ms but writes one row, so the other processes
    // can still read schema_migrations meanwhile: the race the re-check inside BEGIN IMMEDIATE
    // closes. Without it, three of the four fail with "table slow already exists".
    const empty = join(tmp, 'no-migrations');
    mkdirSync(empty);
    openDb(path, { migrationsDir: empty }).close();
    writeFileSync(
      join(dir, '0001_slow.sql'),
      'CREATE TABLE slow (n INTEGER);\nINSERT INTO slow SELECT count(*) FROM (WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000000) SELECT x FROM c);\n',
    );
    writeFileSync(join(dir, '0002_b.sql'), 'CREATE TABLE b (id INTEGER);\n');
    const script = join(tmp, 'open.ts');
    const dbModule = resolve('src/adapters/db.ts');
    // Every process waits for the same start time, so their migrations overlap.
    writeFileSync(
      script,
      `import { openDb } from ${JSON.stringify(dbModule)};
const [path, dir, at] = process.argv.slice(2);
while (Date.now() < Number(at)) { /* wait for the shared start */ }
openDb(path!, { migrationsDir: dir!, busyTimeoutMs: 30_000 }).close();
`,
    );
    const at = String(Date.now() + 3000);
    const children = Array.from({ length: 4 }, () =>
      spawn(resolve('node_modules/.bin/tsx'), [script, path, dir, at], {
        stdio: ['ignore', 'ignore', 'pipe'],
      }),
    );
    return Promise.all(
      children.map(
        (child) =>
          new Promise<{ code: number | null; stderr: string }>((done) => {
            let stderr = '';
            child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
            child.on('close', (code) => {
              done({ code, stderr });
            });
          }),
      ),
    ).then((results) => {
      expect(results).toEqual(Array.from({ length: 4 }, () => ({ code: 0, stderr: '' })));
      db = openDb(path, { migrationsDir: dir });
      expect(
        db.prepare('SELECT version, COUNT(*) AS n FROM schema_migrations GROUP BY version').all(),
      ).toEqual([
        { version: '0001', n: 1 },
        { version: '0002', n: 1 },
      ]);
      expect(db.prepare('SELECT n FROM slow').all()).toEqual([{ n: 3000000 }]);
    });
  }, 60_000);
});

describe('openDb with the shipped migrations (02 §6)', () => {
  it('creates the folder and file, and applies 0001 and 0002 with every table and index', () => {
    const path = join(tmp, 'nested', '.bake-verify', 'demo.sqlite');
    db = openDb(path);
    expect(existsSync(path)).toBe(true);
    expect(names("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).toEqual([
      'feature',
      'llm_cache',
      'risk_assessment',
      'schema_migrations',
      'test_case',
      'test_result',
      'test_run',
    ]);
    expect(
      names(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name",
      ),
    ).toHaveLength(4);
    const indexed = (
      db
        .prepare(
          "SELECT tbl_name AS name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY tbl_name",
        )
        .all() as { name: string }[]
    ).map((r) => r.name);
    expect(indexed).toEqual(['risk_assessment', 'test_result', 'test_run', 'test_run']);
    expect(versions()).toEqual(['0001', '0002']);
  });

  it('applies nothing the second time', () => {
    const path = join(tmp, 'a.sqlite');
    openDb(path).close();
    db = openDb(path);
    expect(migrate(db)).toEqual([]);
    expect(versions()).toEqual(['0001', '0002']);
  });

  it('enforces foreign keys', () => {
    db = openDb(join(tmp, 'a.sqlite'));
    expect(() =>
      db
        ?.prepare(
          "INSERT INTO test_result (run_id, test_id, attempt, status) VALUES ('nope', 'nope', 0, 'passed')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it('enforces CHECK constraints', () => {
    db = openDb(join(tmp, 'a.sqlite'));
    db.prepare("INSERT INTO feature (id, name, json) VALUES ('checkout', 'Checkout', '{}')").run();
    expect(() =>
      db
        ?.prepare(
          "INSERT INTO risk_assessment (feature_id, assessed_at, tier, inputs_json) VALUES ('checkout', '2026-12-20T00:00:00Z', 'P5', '{}')",
        )
        .run(),
    ).toThrow(/CHECK/);
    expect(() =>
      db?.prepare("INSERT INTO test_run (id, source) VALUES ('r1', 'junit')").run(),
    ).toThrow(/CHECK/);
  });

  it('ships migrations/0001_initial.sql next to the package', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain('0001_initial.sql');
  });
});

describe('migrate with a custom folder', () => {
  const t1 = 'CREATE TABLE a (id INTEGER PRIMARY KEY);';
  const t2 = 'CREATE TABLE b (id INTEGER PRIMARY KEY);';

  it('applies files in order, records them, and ignores non-.sql files', () => {
    const dir = migrationsDir({
      '0002_b.sql': t2,
      '0001_a.sql': t1,
      '.DS_Store': 'x',
      'README.md': '# notes',
    });
    db = openDb(join(tmp, 'a.sqlite'), { migrationsDir: dir });
    expect(versions()).toEqual(['0001', '0002']);
    expect(
      names(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('a', 'b') ORDER BY name",
      ),
    ).toEqual(['a', 'b']);
  });

  it('rolls back a failing migration and keeps the earlier ones', () => {
    const dir = migrationsDir({
      '0001_a.sql': t1,
      '0002_b.sql': t2,
      '0003_broken.sql': 'CREATE TABLE c (id INTEGER PRIMARY KEY);\nINSERT INTO nope VALUES (1);',
    });
    const err = errorOf(() => openDb(join(tmp, 'a.sqlite'), { migrationsDir: dir }));
    expect(err.message).toContain('0003_broken.sql');
    db = openDb(join(tmp, 'a.sqlite'), {
      migrationsDir: migrationsDir({ '0003_broken.sql': 'SELECT 1;' }),
    });
    expect(versions()).toEqual(['0001', '0002', '0003']); // 0003 applied only after the fix
    expect(names("SELECT name FROM sqlite_master WHERE name = 'c'")).toEqual([]); // broken 0003 left nothing
  });

  it.each([
    [{ '0001_a.sql': t1, '1_b.sql': t2 }, 'Bad migration file name: 1_b.sql'],
    [{ '0001_a.sql': t1, '0002-b.sql': t2 }, 'Bad migration file name: 0002-b.sql'],
    [
      { '0001_a.sql': t1, '0003_c.sql': t2 },
      'Migrations must be numbered 0001, 0002, … with no gaps: expected 0002, found 0003_c.sql',
    ],
    [
      { '0001_a.sql': t1, '0001_b.sql': t2 },
      'Migrations must be numbered 0001, 0002, … with no gaps: expected 0002, found 0001_b.sql',
    ],
  ])('rejects %j', (files, message) => {
    const err = errorOf(() =>
      openDb(join(tmp, 'a.sqlite'), { migrationsDir: migrationsDir(files) }),
    );
    expect(err.message).toBe(message);
  });

  it.each([
    ['BEGIN;', 'BEGIN;\nCREATE TABLE x (id INTEGER);\nCOMMIT;'],
    ['BEGIN TRANSACTION', 'begin transaction;\nCREATE TABLE x (id INTEGER);'],
    ['COMMIT', 'CREATE TABLE x (id INTEGER);\ncommit;'],
    ['END TRANSACTION', 'CREATE TABLE x (id INTEGER);\nEND TRANSACTION;'],
    ['ROLLBACK', 'ROLLBACK;'],
  ])('rejects a migration with its own transaction control (%s)', (_label, sql) => {
    const err = errorOf(() =>
      openDb(join(tmp, 'a.sqlite'), { migrationsDir: migrationsDir({ '0001_a.sql': sql }) }),
    );
    expect(err.message).toBe(
      'Migration 0001_a.sql must not contain BEGIN, COMMIT, END TRANSACTION or ROLLBACK',
    );
    expect(err.hint).toContain('each migration file in a transaction');
  });

  it('allows triggers (BEGIN … END), and the words in comments or strings', () => {
    const sql = `CREATE TABLE log (msg TEXT);
-- BEGIN; COMMIT; in a comment
/* ROLLBACK; in a block comment */
CREATE TABLE t (id INTEGER PRIMARY KEY);
CREATE TRIGGER t_log AFTER INSERT ON t BEGIN
  INSERT INTO log (msg) VALUES ('commit; rollback;');
END;`;
    db = openDb(join(tmp, 'a.sqlite'), { migrationsDir: migrationsDir({ '0001_a.sql': sql }) });
    db.prepare('INSERT INTO t (id) VALUES (1)').run();
    expect(db.prepare('SELECT msg FROM log').get()).toEqual({ msg: 'commit; rollback;' });
  });

  it('refuses a database with a migration this code does not have', () => {
    const path = join(tmp, 'a.sqlite');
    openDb(path, { migrationsDir: migrationsDir({ '0001_a.sql': t1, '0002_b.sql': t2 }) }).close();
    const older = join(tmp, 'older');
    mkdirSync(older);
    writeFileSync(join(older, '0001_a.sql'), t1);
    const err = errorOf(() => openDb(path, { migrationsDir: older }));
    expect(err.message).toBe(
      `Database ${realpathSync(path)} has migration 0002, which this bake-verify does not know`,
    );
    expect(err.hint).toContain('newer bake-verify');
  });
});

describe('resolveDbPath', () => {
  it('resolves config.db relative to the config file', () => {
    const config = parseConfig(CONFIG_TEMPLATE, 'template');
    expect(resolveDbPath('/work/proj/bake-verify.config.yaml', config)).toBe(
      resolve('/work/proj/.bake-verify/acme-shop.sqlite'),
    );
  });

  it('defaults to ./.bake-verify/<project>.sqlite, with a file-safe name', () => {
    const config = parseConfig(
      CONFIG_TEMPLATE.replace('db: ./.bake-verify/acme-shop.sqlite\n', '').replace(
        'name: acme-shop',
        'name: acme shop/eu',
      ),
      'template',
    );
    expect(config.db).toBeUndefined();
    expect(resolveDbPath('/work/proj/bake-verify.config.yaml', config)).toBe(
      resolve('/work/proj/.bake-verify/acme-shop-eu.sqlite'),
    );
  });
});

describe('node:sqlite warning', () => {
  it('opening a database prints nothing on stderr (no ExperimentalWarning)', () => {
    const script = join(tmp, 'open.mts');
    writeFileSync(
      script,
      `import { openDb } from ${JSON.stringify(resolve('src/adapters/db.ts'))};\nopenDb(${JSON.stringify(join(tmp, 'w.sqlite'))}).close();\nconsole.log('ok');\n`,
    );
    const res = spawnSync(resolve('node_modules/.bin/tsx'), [script], { encoding: 'utf8' });
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('ok\n');
    expect(res.stderr).toBe('');
  });
});

describe('resolveDbPath with the old .suite-health/ folder', () => {
  const noDb = CONFIG_TEMPLATE.replace('db: ./.bake-verify/acme-shop.sqlite\n', '');
  const FOLDER =
    'warning: suite-health was renamed to bake-verify; rename .suite-health/ to .bake-verify/';

  async function withWarnings(run: (r: typeof resolveDbPath) => void): Promise<unknown[][]> {
    vi.resetModules(); // the warning is printed once per process
    const fresh = await import('../../src/adapters/db.js');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      run(fresh.resolveDbPath);
      return errors.mock.calls;
    } finally {
      errors.mockRestore();
    }
  }

  it('uses .suite-health/<project>.sqlite when only that exists, with one warning', async () => {
    const cfg = join(tmp, 'bake-verify.config.yaml');
    mkdirSync(join(tmp, '.suite-health'));
    writeFileSync(join(tmp, '.suite-health', 'acme-shop.sqlite'), '');
    const config = parseConfig(noDb, 'template');
    const calls = await withWarnings((r) => {
      expect(r(cfg, config)).toBe(join(tmp, '.suite-health', 'acme-shop.sqlite'));
      r(cfg, config);
    });
    expect(calls).toEqual([[FOLDER]]);
  });

  it('prefers .bake-verify/ when both exist, without a warning', async () => {
    const cfg = join(tmp, 'bake-verify.config.yaml');
    for (const d of ['.suite-health', '.bake-verify']) {
      mkdirSync(join(tmp, d));
      writeFileSync(join(tmp, d, 'acme-shop.sqlite'), '');
    }
    const config = parseConfig(noDb, 'template');
    const calls = await withWarnings((r) => {
      expect(r(cfg, config)).toBe(join(tmp, '.bake-verify', 'acme-shop.sqlite'));
    });
    expect(calls).toEqual([]);
  });

  it('keeps an explicit db: in .suite-health/ and says to update it', async () => {
    const config = parseConfig(
      CONFIG_TEMPLATE.replace('./.bake-verify/acme-shop', './.suite-health/acme-shop'),
      'template',
    );
    const cfg = join(tmp, 'bake-verify.config.yaml');
    const calls = await withWarnings((r) => {
      expect(r(cfg, config)).toBe(join(tmp, '.suite-health', 'acme-shop.sqlite'));
    });
    expect(calls).toEqual([[`${FOLDER} and update db: in the config`]]);
  });
});
