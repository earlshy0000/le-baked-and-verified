// SQLite storage (02 §6) via node:sqlite. Only this file touches the database driver.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { Config } from '../config/schema.js';
import { BakeVerifyError } from '../errors.js';
import { fileSafe, LEGACY_DATA_DIR, renamedWarning, warnOnce } from './config-file.js';

/** <package>/migrations; src/adapters and dist/adapters sit at the same depth. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));

const NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

/**
 * config.db relative to the config file; default ./.bake-verify/<project>.sqlite (decisions.md),
 * else an existing ./.suite-health/<project>.sqlite from before the rename.
 */
export function resolveDbPath(configPath: string, config: Config): string {
  const base = dirname(configPath);
  const file = `${fileSafe(config.project.name)}.sqlite`;
  let path = resolve(base, config.db ?? `./.bake-verify/${file}`);
  const legacy = resolve(base, LEGACY_DATA_DIR, file);
  if (config.db === undefined && !existsSync(path) && existsSync(legacy)) path = legacy;
  if (path.split(sep).includes(LEGACY_DATA_DIR)) {
    const warning = renamedWarning(`${LEGACY_DATA_DIR}/`, '.bake-verify/');
    warnOnce(config.db === undefined ? warning : `${warning} and update db: in the config`);
  }
  return path;
}

/** Opens (creating the folder if needed) and migrates the database. */
export function openDb(
  path: string,
  opts: { migrationsDir?: string; busyTimeoutMs?: number } = {},
): DatabaseSync {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(
      `PRAGMA foreign_keys = ON; PRAGMA busy_timeout = ${String(Math.trunc(opts.busyTimeoutMs ?? 5000))};`,
    );
    migrate(db, opts.migrationsDir);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/** Code (comments and string literals removed) that controls transactions itself. */
function hasTransactionControl(sql: string): boolean {
  const code = sql
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/'(?:[^']|'')*'/g, "''");
  // A trigger body is "BEGIN <statement> … END;", so only a BEGIN that is a statement counts.
  return (
    /\bBEGIN(\s+(DEFERRED|IMMEDIATE|EXCLUSIVE))?(\s+TRANSACTION)?\s*(;|$)/i.test(code) ||
    /\b(COMMIT|ROLLBACK)\b/i.test(code) ||
    /\bEND\s+TRANSACTION\b/i.test(code)
  );
}

/** The migration files in order, checked for names and gaps. */
function listMigrations(dir: string): { version: string; file: string }[] {
  const files = readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.sql'))
    .sort();
  return files.map((file, i) => {
    const m = NAME.exec(file);
    if (!m) {
      throw new BakeVerifyError(
        `Bad migration file name: ${file}`,
        'Name migrations NNNN_lowercase_words.sql, e.g. 0002_add_index.sql.',
      );
    }
    const expected = String(i + 1).padStart(4, '0');
    if (m[1] !== expected) {
      throw new BakeVerifyError(
        `Migrations must be numbered 0001, 0002, … with no gaps: expected ${expected}, found ${file}`,
        'Renumber the migration files so each number appears once, in order.',
      );
    }
    return { version: expected, file };
  });
}

/**
 * For doctor: the database's migration state, read without writing (a missing file is not
 * created). pending: in this bake-verify, not yet applied; unknown: applied, not known here.
 */
export function migrationStatus(
  path: string,
  dir = MIGRATIONS_DIR,
): { exists: boolean; pending: string[]; unknown: string[] } {
  const versions = listMigrations(dir).map((m) => m.version);
  if (!existsSync(path)) return { exists: false, pending: versions, unknown: [] };
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const hasTable = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
      .get();
    const applied = new Set(
      hasTable
        ? (db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]).map(
            (r) => r.version,
          )
        : [],
    );
    return {
      exists: true,
      pending: versions.filter((v) => !applied.has(v)),
      unknown: [...applied].filter((v) => !versions.includes(v)).sort(),
    };
  } finally {
    db.close();
  }
}

/**
 * Applies pending migrations in order, each in its own transaction with its schema_migrations
 * row (decisions.md). Only *.sql files count; returns the versions applied now.
 */
export function migrate(db: DatabaseSync, dir = MIGRATIONS_DIR): string[] {
  const migrations = listMigrations(dir);

  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)',
  );
  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: string }[]).map(
      (r) => r.version,
    ),
  );
  const known = new Set(migrations.map((m) => m.version));
  const unknown = [...applied].filter((v) => !known.has(v)).sort();
  if (unknown.length > 0) {
    throw new BakeVerifyError(
      `Database ${db.location() ?? ':memory:'} has migration ${unknown.join(', ')}, which this bake-verify does not know`,
      'It was created by a newer bake-verify. Upgrade bake-verify, or point db: at another file.',
    );
  }

  const done: string[] = [];
  for (const { version, file } of migrations) {
    if (applied.has(version)) continue;
    const sql = readFileSync(join(dir, file), 'utf8');
    if (hasTransactionControl(sql)) {
      throw new BakeVerifyError(
        `Migration ${file} must not contain BEGIN, COMMIT, END TRANSACTION or ROLLBACK`,
        'bake-verify wraps each migration file in a transaction; remove the transaction statements.',
      );
    }
    // IMMEDIATE takes the write lock up front (waiting up to busy_timeout), and the re-check
    // inside it skips a file another process applied meanwhile (decisions.md "Migration race").
    db.exec('BEGIN IMMEDIATE');
    try {
      if (db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(version)) {
        db.exec('COMMIT');
        continue;
      }
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        version,
        file,
        new Date().toISOString(),
      );
      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw new BakeVerifyError(
        `Migration ${file} failed: ${(err as Error).message}`,
        'Nothing from this file was applied. Fix the SQL and run again.',
      );
    }
    done.push(version);
  }
  return done;
}
