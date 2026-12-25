import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { addedFiles, churnByFeature } from '../../src/adapters/git.js';
import { churnLevels } from '../../src/core/risk/likelihood.js';
import { BakeVerifyError } from '../../src/errors.js';

const NOW = new Date('2026-12-19T00:00:00Z');
const daysAgo = (d: number): string => new Date(NOW.getTime() - d * 86_400_000).toISOString();

// Keep the user's git config (signing, hooks, diff drivers) out of the test repos.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

let tmp: string;
let repo: string;

function git(cwd: string, args: string[], env: Record<string, string> = {}): string {
  return execFileSync('git', args, { cwd, env: { ...GIT_ENV, ...env }, encoding: 'utf8' });
}

function write(path: string, content: string | Buffer): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
}

function lines(n: number, prefix = 'line'): string {
  return Array.from({ length: n }, (_, i) => `${prefix} ${String(i)}\n`).join('');
}

/** Commits everything in the work tree with a fixed author and committer date. */
function commit(message: string, ageDays: number): void {
  git(repo, ['add', '-A']);
  const date = daysAgo(ageDays);
  git(repo, ['commit', '-q', '--allow-empty', '-m', message], {
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'bake-verify-git-'));
  repo = join(tmp, 'repo');
  mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const mappings = [
  { glob: 'src/checkout/**', features: ['checkout'] },
  { glob: 'src/account/**', features: ['profile-edit'] },
];
const featureIds = ['checkout', 'profile-edit', 'search'];
const run = (overrides: Partial<Parameters<typeof churnByFeature>[0]> = {}) =>
  churnByFeature({ repoPath: repo, mappings, featureIds, windowDays: 90, now: NOW, ...overrides });

describe('churnByFeature', () => {
  it('sums added + deleted lines per feature across commits, in featureIds order', async () => {
    write('src/checkout/cart.ts', lines(10));
    write('src/account/profile.ts', lines(4));
    write('README.md', lines(50)); // matches no feature
    commit('add', 30);
    write('src/checkout/cart.ts', lines(6)); // 6 lines kept, 4 deleted
    write('src/checkout/pay.ts', lines(3));
    commit('edit', 10);

    const { churn, warnings } = await run();
    expect(churn).toEqual([
      { id: 'checkout', lines: 10 + 4 + 3 },
      { id: 'profile-edit', lines: 4 },
      { id: 'search', lines: null }, // no mapping globs
    ]);
    expect(warnings).toEqual([]);
  });

  it('counts only commits inside the window', async () => {
    write('src/checkout/cart.ts', lines(100));
    commit('old', 91);
    write('src/checkout/cart.ts', lines(102));
    commit('inside', 89);
    expect((await run()).churn[0]).toEqual({ id: 'checkout', lines: 2 });
  });

  it('gives 0 (not null) to mapped features when no commit is in the window', async () => {
    write('src/checkout/cart.ts', lines(5));
    commit('old', 200);
    expect((await run()).churn.map((c) => c.lines)).toEqual([0, 0, null]);
  });

  it('gives 0 to mapped features in a repo with no commits', async () => {
    expect((await run()).churn.map((c) => c.lines)).toEqual([0, 0, null]);
  });

  it('counts binary files as 0 lines', async () => {
    write('src/checkout/logo.png', Buffer.from([0, 1, 2, 3, 0, 255]));
    commit('binary', 5);
    expect((await run()).churn[0]).toEqual({ id: 'checkout', lines: 0 });
  });

  it('counts a rename by its real diff, for the old and the new path', async () => {
    write('src/account/address.ts', lines(20));
    commit('add', 60);
    mkdirSync(join(repo, 'src/checkout'));
    git(repo, ['mv', 'src/account/address.ts', 'src/checkout/address.ts']);
    write('src/checkout/address.ts', lines(20) + 'extra\n');
    commit('move to checkout', 5);

    const { churn } = await run();
    expect(churn[0]).toEqual({ id: 'checkout', lines: 1 });
    expect(churn[1]).toEqual({ id: 'profile-edit', lines: 20 + 1 }); // add + the moved-away rename
  });

  it('counts a file once per feature, even when several globs match it', async () => {
    write('src/checkout/cart.ts', lines(7));
    commit('add', 1);
    const { churn } = await run({
      mappings: [
        { glob: 'src/checkout/**', features: ['checkout'] },
        { glob: 'src/**/*.ts', features: ['checkout', 'profile-edit'] },
      ],
    });
    expect(churn.map((c) => c.lines)).toEqual([7, 7, null]);
  });

  it('handles paths with spaces and non-ASCII characters', async () => {
    write('src/checkout/my file é.ts', lines(3));
    commit('add', 1);
    expect((await run()).churn[0]).toEqual({ id: 'checkout', lines: 3 });
  });

  it('does not match dotfiles with ** (documented in decisions.md)', async () => {
    write('.github/ci.yml', lines(4));
    commit('ci', 1);
    const { churn } = await run({ mappings: [{ glob: '**/*.yml', features: ['checkout'] }] });
    expect(churn[0]).toEqual({ id: 'checkout', lines: 0 });
  });

  it('matches globs relative to repoPath when it is a subfolder of the git repo', async () => {
    write('app/src/checkout/cart.ts', lines(5));
    write('src/checkout/outside.ts', lines(9)); // outside repoPath: ignored
    commit('add', 1);
    expect((await run({ repoPath: join(repo, 'app') })).churn[0]).toEqual({
      id: 'checkout',
      lines: 5,
    });
  });

  // Guard: git 2.54 already ignores textconv and diff.external for --numstat; the
  // --no-textconv/--no-ext-diff flags keep it that way if a git version ever changes that.
  it('ignores external diff drivers and textconv from the repo config', async () => {
    const tripler = join(tmp, 'triple.sh'); // a working textconv that triples the content
    writeFileSync(tripler, '#!/bin/sh\ncat "$1"; cat "$1"; cat "$1"\n', { mode: 0o755 });
    write('.gitattributes', 'cart.ts diff=fake\n');
    write('src/checkout/cart.ts', lines(4));
    git(repo, ['config', 'diff.fake.textconv', tripler]);
    git(repo, ['config', 'diff.external', tripler]);
    commit('add', 1);
    expect(git(repo, ['log', '-p', '--format=', '--', 'src/checkout/cart.ts'])).toContain(
      '+line 0\n+line 1\n+line 2\n+line 3\n+line 0', // textconv is active for patches
    );
    expect((await run()).churn[0]).toEqual({ id: 'checkout', lines: 4 });
  });

  it('warns on a shallow clone', async () => {
    write('src/checkout/cart.ts', lines(5));
    commit('one', 20);
    write('src/checkout/cart.ts', lines(8));
    commit('two', 10);
    const clone = join(tmp, 'shallow');
    git(tmp, ['clone', '-q', '--depth', '1', `file://${repo}`, clone]);

    const { churn, warnings } = await run({ repoPath: clone });
    expect(warnings).toEqual(['shallow clone: churn incomplete, use fetch-depth: 0']);
    expect(churn[0]?.lines).toBeTypeOf('number');
  });

  it('throws BakeVerifyError outside a git repo', async () => {
    const notRepo = join(tmp, 'plain');
    mkdirSync(notRepo);
    const err: unknown = await run({ repoPath: notRepo }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BakeVerifyError);
    expect((err as BakeVerifyError).hint).toContain('project.repoPath');
  });

  it('feeds core/risk churnLevels unchanged', async () => {
    write('src/checkout/cart.ts', lines(30));
    write('src/account/profile.ts', lines(10));
    commit('add', 1);
    const { levels, warnings } = churnLevels((await run()).churn);
    expect(levels).toEqual({ checkout: 5, 'profile-edit': 1, search: 1 });
    expect(warnings).toEqual([{ featureId: 'search', message: 'churn unknown: no mapping globs' }]);
  });
});

describe('addedFiles (decisions.md "Monthly report", M6)', () => {
  it('lists files added between two times, not renames, edits or later adds', async () => {
    write('tests/old.spec.ts', 'a\n');
    write('tests/moved.spec.ts', lines(20));
    commit('old', 40);
    write('tests/new.spec.ts', 'b\n');
    write('tests/old.spec.ts', 'a2\n');
    git(repo, ['mv', 'tests/moved.spec.ts', 'tests/renamed.spec.ts']);
    commit('new, edit, rename', 20);
    write('tests/later.spec.ts', 'c\n');
    commit('later', 2);
    expect(await addedFiles(repo, daysAgo(30), daysAgo(10))).toEqual(['tests/new.spec.ts']);
    expect(await addedFiles(join(tmp, 'nope'), daysAgo(30), daysAgo(10))).toBeNull();
  });
});
