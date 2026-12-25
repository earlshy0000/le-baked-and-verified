import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { BakeVerifyError } from '../errors.js';

const run = promisify(execFile);
// shortcut: buffers the whole log in memory; switch to spawn + streaming if a repo exceeds this.
const MAX_BUFFER = 256 * 1024 * 1024;

export const SHALLOW_WARNING = 'shallow clone: churn incomplete, use fetch-depth: 0';

export interface ChurnOptions {
  /** Resolved path of the analyzed repo (or a subfolder of it). */
  repoPath: string;
  mappings: { glob: string; features: string[] }[];
  /** features.yaml order; the result keeps it. */
  featureIds: string[];
  windowDays: number;
  now?: Date;
}

async function git(repoPath: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', args, {
    cwd: repoPath,
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER,
  });
  return stdout;
}

/** One changed file of one commit; a rename lists both paths. */
interface FileChange {
  paths: string[];
  lines: number;
}

/** Parses `git log --numstat -z --format=` output. */
function parseNumstat(out: string): FileChange[] {
  const tokens = out.split('\0');
  const changes: FileChange[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const m = /^\n*(\d+|-)\t(\d+|-)\t(.*)$/s.exec(tokens[i] ?? '');
    if (!m) continue;
    const [, added = '-', deleted = '-', path = ''] = m;
    // Binary files show "-"; they count as touched with 0 lines.
    const count = (added === '-' ? 0 : Number(added)) + (deleted === '-' ? 0 : Number(deleted));
    if (path !== '') {
      changes.push({ paths: [path], lines: count });
    } else {
      // Rename/copy: empty path, then the old and new paths as the next two tokens.
      changes.push({ paths: [tokens[i + 1] ?? '', tokens[i + 2] ?? ''], lines: count });
      i += 2;
    }
  }
  return changes;
}

/**
 * Lines added + deleted per feature in the last windowDays (03 §1.2), on files matching the
 * feature's select.mappings globs. null = the feature has no globs (core turns it into churn 1).
 */
export async function churnByFeature(
  opts: ChurnOptions,
): Promise<{ churn: { id: string; lines: number | null }[]; warnings: string[] }> {
  const { repoPath, mappings, featureIds, windowDays, now = new Date() } = opts;
  const warnings: string[] = [];

  let shallow: string;
  try {
    shallow = (await git(repoPath, ['rev-parse', '--is-shallow-repository'])).trim();
  } catch {
    throw new BakeVerifyError(
      `Not a git repository: ${repoPath}`,
      'Set project.repoPath in bake-verify.config.yaml to a git checkout.',
    );
  }
  if (shallow === 'true') warnings.push(SHALLOW_WARNING);

  const hasCommits = await git(repoPath, ['rev-parse', '--verify', '--quiet', 'HEAD']).then(
    () => true,
    () => false,
  );
  const since = new Date(now.getTime() - windowDays * 86_400_000).toISOString();
  const changes = hasCommits
    ? parseNumstat(
        await git(repoPath, [
          '-c',
          'core.quotePath=false',
          'log',
          `--since=${since}`,
          '--numstat',
          '-M', // real diff for renames, whatever diff.renames says
          '-z',
          '--relative', // paths relative to repoPath, and only files under it
          '--format=',
          '--no-color',
          '--no-show-signature',
          '--no-ext-diff', // custom diff drivers must not change line counts
          '--no-textconv',
        ]),
      )
    : [];

  const globsByFeature = new Map<string, string[]>();
  for (const { glob, features } of mappings) {
    for (const id of features) globsByFeature.set(id, [...(globsByFeature.get(id) ?? []), glob]);
  }

  const churn = featureIds.map((id) => {
    const globs = globsByFeature.get(id);
    if (!globs) return { id, lines: null };
    // Each file change counts once per feature, if any of its paths matches any glob.
    // posix: git paths use "/" on every OS. Globs do not match dotfiles (decisions.md).
    const lines = changes
      .filter((c) => c.paths.some((p) => globs.some((g) => posix.matchesGlob(p, g))))
      .reduce((sum, c) => sum + c.lines, 0);
    return { id, lines };
  });
  return { churn, warnings };
}

/**
 * Files changed between the merge base of base and head, and head (03 §3.1), relative to
 * repoPath; outside it they keep a ../ path (decisions.md "select command", C3). Both paths of a
 * rename. null when git fails: select then runs everything (03 §3.4).
 */
export async function changedFiles(
  repoPath: string,
  base: string,
  head: string,
): Promise<string[] | null> {
  try {
    const top = (await git(repoPath, ['rev-parse', '--show-toplevel'])).trim();
    const out = await git(repoPath, [
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      `${base}...${head}`,
      '--',
    ]);
    const here = await realpath(repoPath);
    return out
      .split('\0')
      .filter((p) => p !== '')
      .map((p) => relative(here, join(top, p)).split(sep).join('/'));
  } catch {
    return null;
  }
}

/**
 * Files added in commits from `since` up to `until` (ISO), relative to repoPath (03 §4.2 coverage
 * added, decisions.md "Monthly report" M6). Renames are detected (-M) and so not counted as added.
 * null when git fails.
 */
export async function addedFiles(
  repoPath: string,
  since: string,
  until: string,
): Promise<string[] | null> {
  try {
    const top = (await git(repoPath, ['rev-parse', '--show-toplevel'])).trim();
    const out = await git(repoPath, [
      'log',
      '--diff-filter=A',
      '-M',
      '--name-only',
      '-z',
      '--format=',
      `--since=${since}`,
      `--until=${until}`,
      '--',
    ]);
    const here = await realpath(repoPath);
    const files = out
      .split('\0')
      .map((p) => p.trim())
      .filter((p) => p !== '')
      .map((p) => relative(here, join(top, p)).split(sep).join('/'));
    return [...new Set(files)].sort();
  } catch {
    return null;
  }
}
