// Import graph of the test project (03 §3.1), with the TypeScript compiler API (decisions.md
// "Import graph"): which spec files import a file, directly or through other files.
import { readFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { posix } from 'node:path';
import ts from 'typescript';
import { BakeVerifyError } from '../errors.js';
import { listTestFiles } from './test-files.js';

/** Playwright's default testMatch. */
export const DEFAULT_TEST_MATCH = ['**/*.@(spec|test).?(c|m)[jt]s?(x)'];
const CODE = /\.(?:[cm]?[jt]sx?)$/;
const BUILTINS = new Set(builtinModules);

export interface ImportGraph {
  /** Spec files, repo-relative POSIX paths, sorted. */
  specs: string[];
  /** The spec files that import `file` (repo-relative), directly or transitively; a spec includes itself. */
  importersOf(file: string): string[];
  /** Imports that resolved to no file, for select's safety rules (decisions.md "Selection"). */
  unresolved: Unresolved[];
}

export interface Unresolved {
  from: string;
  specifier: string;
  /** package: a bare package name (likely not installed), ignored by select. local: anything else. */
  kind: 'local' | 'package';
}

// An npm package name, optionally scoped, then an optional subpath.
const PACKAGE = /^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*(?:\/.*)?$/;

/** S1: relative, absolute, a tsconfig paths pattern, `#`/`~` or not a valid package name is local. */
export function unresolvedKind(
  specifier: string,
  pathPatterns: readonly string[],
): Unresolved['kind'] {
  if (/^[./#~]/.test(specifier)) return 'local';
  const matchesPattern = pathPatterns.some((p) => {
    const star = p.indexOf('*');
    return star === -1
      ? specifier === p
      : specifier.startsWith(p.slice(0, star)) && specifier.endsWith(p.slice(star + 1));
  });
  return matchesPattern || !PACKAGE.test(specifier) ? 'local' : 'package';
}

const DEFAULT_OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
};

/** The nearest tsconfig.json from testDir up to repoPath, never above it (its extends may be). */
function compilerOptions(repoPath: string, testDir: string): ts.CompilerOptions {
  for (let dir = resolve(repoPath, testDir); ; dir = dirname(dir)) {
    const path = join(dir, 'tsconfig.json');
    if (ts.sys.fileExists(path)) {
      const read = ts.readConfigFile(path, (p) => ts.sys.readFile(p));
      // 18003: "No inputs were found", which does not matter for resolving imports.
      const parsed = read.error
        ? undefined
        : ts.parseJsonConfigFileContent(read.config, ts.sys, dir, undefined, path);
      const error = read.error ?? parsed?.errors.find((e) => e.code !== 18003);
      if (error || !parsed) {
        const message = error
          ? ts.flattenDiagnosticMessageText(error.messageText, '\n')
          : 'unreadable';
        throw new BakeVerifyError(
          `Cannot read ${path}: ${message}`,
          'Fix the tsconfig: select needs it to resolve path aliases in the tests.',
        );
      }
      return parsed.options;
    }
    if (dir === resolve(repoPath) || dirname(dir) === dir) return DEFAULT_OPTIONS;
  }
}

/** Whether a repo-relative file is a spec: it matches a testMatch glob relative to testDir. */
export function isSpecFile(
  file: string,
  testDir: string,
  patterns: readonly string[] = DEFAULT_TEST_MATCH,
): boolean {
  const testRoot = posix.normalize(testDir.split(sep).join('/')).replace(/\/$/, '');
  if (testRoot !== '.' && !file.startsWith(`${testRoot}/`)) return false;
  const inTestDir = testRoot === '.' ? file : posix.relative(testRoot, file);
  return patterns.some((g) => posix.matchesGlob(inTestDir, g));
}

export async function buildImportGraph(
  repoPath: string,
  testDir: string,
  opts: { testMatch?: readonly string[] } = {},
): Promise<ImportGraph> {
  const root = resolve(repoPath);
  const toRepo = (abs: string) => relative(root, abs).split(sep).join('/');
  const patterns = opts.testMatch ?? DEFAULT_TEST_MATCH;

  // Sorted, so specs and unresolved come out the same on every OS.
  const files = (await listTestFiles(repoPath, testDir))
    .sort()
    .filter((f) => CODE.test(f) && !f.endsWith('.d.ts'));
  const specs = files.filter((f) => isSpecFile(f, testDir, patterns));

  // Resolving JS and JSON files too: a changed helper.js or data.json must reach its specs.
  const options = { ...compilerOptions(repoPath, testDir), allowJs: true, resolveJsonModule: true };
  const cache = ts.createModuleResolutionCache(root, (s) => s, options);
  const importedBy = new Map<string, Set<string>>();
  const unresolved: Unresolved[] = [];
  const pathPatterns = Object.keys(options.paths ?? {});

  for (const file of files) {
    const abs = join(root, file);
    const text = await readFile(abs, 'utf8');
    for (const { fileName: specifier } of ts.preProcessFile(text, true, true).importedFiles) {
      if (specifier.startsWith('node:') || BUILTINS.has(specifier)) continue;
      const resolved = ts.resolveModuleName(specifier, abs, options, ts.sys, cache).resolvedModule;
      if (!resolved) {
        unresolved.push({ from: file, specifier, kind: unresolvedKind(specifier, pathPatterns) });
        continue;
      }
      if (resolved.isExternalLibraryImport) continue;
      const target = toRepo(resolve(resolved.resolvedFileName));
      if (target.startsWith('../')) continue; // outside the repo: no diff can name it
      let set = importedBy.get(target);
      if (!set) importedBy.set(target, (set = new Set()));
      set.add(file);
    }
  }

  const specSet = new Set(specs);
  return {
    specs,
    unresolved,
    importersOf(file) {
      const seen = new Set([file]);
      const queue = [file];
      for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
        for (const importer of importedBy.get(next) ?? []) {
          if (!seen.has(importer)) {
            seen.add(importer);
            queue.push(importer);
          }
        }
      }
      return [...seen].filter((f) => specSet.has(f)).sort();
    },
  };
}
