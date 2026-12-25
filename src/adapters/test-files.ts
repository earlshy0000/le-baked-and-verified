import { glob, stat } from 'node:fs/promises';
import { join, posix, relative, sep } from 'node:path';
import type { Feature } from '../config/schema.js';
import type { CoverageInput, Tier } from '../core/risk/types.js';
import { BakeVerifyError } from '../errors.js';

/** Files under repoPath/testDir as repo-relative posix paths. Dotfiles are skipped, like churn. */
export async function listTestFiles(repoPath: string, testDir: string): Promise<string[]> {
  const root = join(repoPath, testDir);
  const isDir = await stat(root).then(
    (s) => s.isDirectory(),
    () => false,
  );
  // fs.glob on a missing cwd silently yields nothing, which would read as "no tests".
  if (!isDir) {
    throw new BakeVerifyError(
      `testDir not found: ${root}`,
      'Set project.testDir in bake-verify.config.yaml, relative to project.repoPath.',
    );
  }
  const files: string[] = [];
  for await (const entry of glob('**', { cwd: root, withFileTypes: true })) {
    if (entry.isFile()) {
      files.push(relative(repoPath, join(entry.parentPath, entry.name)).split(sep).join('/'));
    }
  }
  return files;
}

const anyMatch = (globs: string[], files: string[]): boolean =>
  globs.some((g) => files.some((f) => posix.matchesGlob(f, g)));

/** Coverage input for core/risk coverageGap; globs are relative to repoPath. */
export function coverageInput(feature: Feature, files: string[]): CoverageInput {
  return {
    featureTestsMatch: feature.tests !== undefined && anyMatch(feature.tests, files),
    pathTestsMatch: feature.paths.map((p) =>
      typeof p === 'string' || p.tests === undefined ? null : anyMatch(p.tests, files),
    ),
  };
}

const TIER_ORDER: Tier[] = ['P0', 'P1', 'P2', 'P3'];

/** Whether a test file matches the feature's test globs, feature-level or per path. */
export function featureHasTest(feature: Feature, file: string): boolean {
  return [
    ...(feature.tests ?? []),
    ...feature.paths.flatMap((p) => (typeof p === 'string' ? [] : (p.tests ?? []))),
  ].some((g) => posix.matchesGlob(file, g));
}

/**
 * Tier of each test file: the highest tier among the features whose test globs (feature-level
 * and per-path) match it (03 §2.4 escalation). Files that match no tiered feature are left out.
 */
export function tierByTestFile(
  features: Feature[],
  tiers: ReadonlyMap<string, Tier>,
  files: string[],
): Map<string, Tier> {
  const result = new Map<string, Tier>();
  for (const feature of features) {
    const tier = tiers.get(feature.id);
    if (tier === undefined) continue;
    for (const file of files) {
      if (!featureHasTest(feature, file)) continue;
      const current = result.get(file);
      if (current === undefined || TIER_ORDER.indexOf(tier) < TIER_ORDER.indexOf(current)) {
        result.set(file, tier);
      }
    }
  }
  return result;
}
