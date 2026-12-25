import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { changedFiles } from '../../src/adapters/git.js';
import { renderFiles, renderGrep, selectProject } from '../../src/cli/select.js';
import type { Selection } from '../../src/core/select/select.js';

// Demo tiers (assess): checkout P0, admin P1 (floor), login P2, search P3.
// Demo specs: admin/users, auth/login, auth/logout, checkout/payment.
let tmp: string;
let repo: string;
let config: string;
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Demo',
  GIT_AUTHOR_EMAIL: 'demo@example.invalid',
  GIT_COMMITTER_NAME: 'Demo',
  GIT_COMMITTER_EMAIL: 'demo@example.invalid',
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const write = (path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
/** A branch "change" off main with one commit holding the edits. */
const change = (edit: () => void) => {
  git(repo, 'checkout', '-q', '-B', 'change', 'main');
  edit();
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'change');
};
const select = () => selectProject(config, { base: 'main', head: 'HEAD' });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'select-'));
  repo = join(tmp, 'demo');
  buildDemoRepo(repo, new Date('2026-12-23T12:00:00Z'));
  config = join(repo, 'bake-verify.config.yaml');
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe('changedFiles', () => {
  it('lists the files changed since the merge base, both paths of a rename', async () => {
    change(() => {
      renameSync(join(repo, 'src/admin/users.ts'), join(repo, 'src/admin/people.ts'));
      write('src/checkout/cart.ts', 'export const cart = 2;\n');
    });
    // A commit on main after the branch point is not part of the change.
    git(repo, 'checkout', '-q', 'main');
    write('src/search/query.ts', 'export const q = 1;\n');
    git(repo, 'commit', '-q', '-am', 'main moves on');
    git(repo, 'checkout', '-q', 'change');
    expect((await changedFiles(repo, 'main', 'HEAD'))?.sort()).toEqual([
      'src/admin/people.ts',
      'src/admin/users.ts',
      'src/checkout/cart.ts',
    ]);
  });

  it('is null when git fails (an unknown ref)', async () => {
    expect(await changedFiles(repo, 'no-such-branch', 'HEAD')).toBeNull();
  });

  it('C3: in a bigger repo, paths are repoPath-relative and outside files keep ../', async () => {
    const mono = join(tmp, 'mono');
    mkdirSync(mono);
    git(mono, 'init', '-q', '-b', 'main');
    mkdirSync(join(mono, 'apps/web'), { recursive: true });
    writeFileSync(join(mono, 'apps/web/a.ts'), '1\n');
    writeFileSync(join(mono, 'pnpm-lock.yaml'), 'a\n');
    git(mono, 'add', '-A');
    git(mono, 'commit', '-q', '-m', 'one');
    git(mono, 'checkout', '-q', '-b', 'change');
    writeFileSync(join(mono, 'apps/web/a.ts'), '2\n');
    writeFileSync(join(mono, 'pnpm-lock.yaml'), 'b\n');
    git(mono, 'commit', '-q', '-am', 'two');
    expect((await changedFiles(join(mono, 'apps/web'), 'main', 'HEAD'))?.sort()).toEqual([
      '../../pnpm-lock.yaml',
      'a.ts',
    ]);
  });
});

describe('selectProject on the demo repo', () => {
  it('a changed spec: itself plus the P0 spec', async () => {
    change(() => {
      write('tests/auth/logout.spec.ts', "// edited\nimport { test } from '@playwright/test';\n");
    });
    const { selection } = await select();
    expect(selection.all).toBe(false);
    expect(selection.specs).toEqual([
      'tests/checkout/payment.spec.ts',
      'tests/auth/logout.spec.ts',
    ]);
  });

  it('a page object selects its importers', async () => {
    write('tests/pages/users.ts', 'export const usersPage = 1;\n');
    write('tests/admin/users.spec.ts', "import { usersPage } from '../pages/users';\nusersPage;\n");
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'page object');
    change(() => {
      write('tests/pages/users.ts', 'export const usersPage = 2;\n');
    });
    const { selection } = await select();
    expect(selection.specs).toEqual([
      'tests/checkout/payment.spec.ts',
      'tests/admin/users.spec.ts',
    ]);
    expect(selection.reasons['tests/admin/users.spec.ts']).toEqual([
      'imports tests/pages/users.ts (changed)',
    ]);
  });

  it('an unmapped source change: the P0+P1 fallback (checkout, admin)', async () => {
    change(() => {
      write('src/admin/users.ts', 'export const users = 2;\n');
    });
    const { selection } = await select();
    expect(selection.specs).toEqual([
      'tests/checkout/payment.spec.ts',
      'tests/admin/users.spec.ts',
    ]);
    expect(selection.features).toEqual(['checkout', 'admin']);
  });

  it('warns when a selected feature has no spec files', async () => {
    change(() => {
      write('src/search/query.ts', 'export const q = 2;\n');
    });
    const { selection, warnings } = await select();
    expect(selection.features).toEqual(['checkout', 'search']);
    expect(warnings).toContain('search: selected, but no spec matches its test globs');
  });

  it('a lockfile change runs everything', async () => {
    change(() => {
      write('pnpm-lock.yaml', 'lockfileVersion: 9\n');
    });
    const { selection } = await select();
    expect(selection).toMatchObject({
      all: true,
      allReason: 'pnpm-lock.yaml changed (runs everything)',
    });
    expect(selection.specs).toHaveLength(4);
  });

  it('a features.yaml change runs everything (S4)', async () => {
    change(() => {
      appendFileSync(join(repo, 'features.yaml'), '# reviewed\n');
    });
    expect((await select()).selection.all).toBe(true);
  });

  it('git failure: runs everything with a warning', async () => {
    const { selection, warnings } = await selectProject(config, { base: 'nope', head: 'HEAD' });
    expect(selection).toMatchObject({ all: true, allReason: 'git diff failed' });
    expect(warnings.join('\n')).toContain('git diff nope...HEAD failed');
  });
});

const sel = (over: Partial<Selection>): Selection => ({
  all: false,
  specs: [],
  features: [],
  reasons: {},
  ...over,
});
const FEATURES = [
  { id: 'checkout', tags: ['@checkout'], testGlobs: ['tests/checkout/**'] },
  { id: 'login', tags: ['@auth', '@login.v2'], testGlobs: ['tests/auth/**'] },
  { id: 'admin', tags: [], testGlobs: ['tests/admin/**'] },
];

describe('output formats (03 §3.3)', () => {
  it('files: one path per line; nothing when everything runs (C1)', () => {
    expect(renderFiles(sel({ specs: ['tests/a.spec.ts', 'tests/b.spec.ts'] }))).toEqual({
      text: 'tests/a.spec.ts\ntests/b.spec.ts',
    });
    expect(
      renderFiles(sel({ all: true, allReason: 'the diff is empty', specs: ['tests/a.spec.ts'] })),
    ).toEqual({
      text: '',
      note: 'running everything: the diff is empty',
    });
    expect(renderFiles(sel({}))).toEqual({
      text: '',
      note: 'nothing selected: running everything',
    });
  });

  it('grep: the escaped, sorted tags of the selected specs’ features', () => {
    const s = sel({ specs: ['tests/checkout/pay.spec.ts', 'tests/auth/login.spec.ts'] });
    expect(renderGrep(s, FEATURES)).toEqual({ text: '@auth|@checkout|@login\\.v2' });
  });

  it('grep: .* when a selected spec has no tagged feature, or everything runs (C2)', () => {
    expect(renderGrep(sel({ specs: ['tests/admin/users.spec.ts'] }), FEATURES)).toEqual({
      text: '.*',
      note: 'tests/admin/users.spec.ts has no feature tag: --grep matches everything',
    });
    expect(renderGrep(sel({ specs: ['tests/misc/x.spec.ts'] }), FEATURES).text).toBe('.*');
    expect(renderGrep(sel({ all: true, allReason: 'git diff failed' }), FEATURES)).toEqual({
      text: '.*',
      note: 'running everything: git diff failed',
    });
  });
});

describe('bake-verify select (subprocess)', () => {
  const tsx = resolve('node_modules/.bin/tsx');
  const entry = resolve('src/cli/index.ts');
  const cli = (args: string[]) => spawnSync(tsx, [entry, ...args], { encoding: 'utf8' });

  it('stdout has only the selection; warnings and notes go to stderr', () => {
    change(() => {
      write('tests/auth/logout.spec.ts', '// edited\n');
    });
    const files = cli(['select', '--config', config, '--base', 'main']);
    expect(files.status).toBe(0);
    expect(files.stdout).toBe('tests/checkout/payment.spec.ts\ntests/auth/logout.spec.ts\n');
    expect(files.stderr).toContain('warning:');

    const grep = cli(['select', '--config', config, '--base', 'main', '--format', 'grep']);
    expect(grep.stdout).toBe('@auth|@checkout\n');

    const json = cli(['select', '--config', config, '--base', 'main', '--format', 'json']);
    expect(JSON.parse(json.stdout)).toMatchObject({
      all: false,
      specs: ['tests/checkout/payment.spec.ts', 'tests/auth/logout.spec.ts'],
      reasons: { 'tests/auth/logout.spec.ts': ['changed'] },
    });
  });

  it('files prints nothing and exits 0 when git fails', () => {
    const r = cli(['select', '--config', config, '--base', 'nope']);
    expect(r).toMatchObject({ status: 0, stdout: '' });
    expect(r.stderr).toContain('running everything: git diff failed');
  });

  it('rejects an unknown format', () => {
    const r = cli(['select', '--config', config, '--base', 'main', '--format', 'xml']);
    expect(r.status).toBe(1);
  });
});
