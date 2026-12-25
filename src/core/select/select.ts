// Change-based selection (03 §3, decisions.md "Selection"). Pure: the caller does git, the import
// graph, the assessment and glob matching (passed in as matchesGlob).
import type { Tier } from '../risk/types.js';

export interface SelectFeature {
  id: string;
  /** From assess, computed when select runs (S3); null: never pulled in by tier. */
  tier: Tier | null;
  /** Feature-level and per-path test globs from features.yaml. */
  testGlobs: string[];
}

export interface SelectInput {
  /** Repo-relative changed files; null when git failed. */
  changed: string[] | null;
  /** Repo-relative POSIX, '.' for the repo root. */
  testDir: string;
  /** Spec globs relative to testDir (select.testMatch or Playwright's default). */
  testMatch: readonly string[];
  /** Existing spec files. */
  specs: readonly string[];
  /** Specs that import a file, transitively; a spec includes itself. */
  importersOf: (file: string) => string[];
  /** Unresolved imports of kind local (S1). */
  unresolvedLocal: readonly { from: string; specifier: string }[];
  features: readonly SelectFeature[];
  mappings: readonly { glob: string; features: readonly string[] }[];
  alwaysInclude: readonly Tier[];
  fallbackOnUnknown: Tier;
  /** bake-verify.config.yaml and features.yaml, repo-relative (S4). */
  configFiles: readonly string[];
  matchesGlob: (path: string, glob: string) => boolean;
}

export interface Selection {
  all: boolean;
  allReason?: string;
  /** Sorted by tier (P0 first, specs of no feature last), then file. */
  specs: string[];
  /** Features selected (mapped, alwaysInclude or fallback), by tier then id; some may have no specs. */
  features: string[];
  /** Why each spec is in; empty when all. */
  reasons: Record<string, string[]>;
}

export const RUN_ALL_REASON = 'runs everything';
const TIERS: Tier[] = ['P0', 'P1', 'P2', 'P3'];
const rank = (t: Tier | null | undefined) => (t == null ? TIERS.length : TIERS.indexOf(t));

/** 03 §3.4 plus tsconfig and the bake-verify config files (S4). */
const RUN_ALL: RegExp[] = [
  /(^|\/)playwright\.config\.[^/]+$/,
  /(^|\/)package\.json$/,
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/,
  /^\.github\/workflows\//,
  /^\.circleci\//,
  /^(\.gitlab-ci\.yml|azure-pipelines\.yml|Jenkinsfile)$/,
  /(^|\/)tsconfig[^/]*\.json$/,
];

export function selectSpecs(input: SelectInput): Selection {
  const { specs, features, matchesGlob } = input;
  const specTier = new Map<string, Tier | null>(
    specs.map((s) => {
      const tiers = features
        .filter((f) => f.testGlobs.some((g) => matchesGlob(s, g)))
        .map((f) => f.tier);
      return [s, tiers.reduce<Tier | null>((best, t) => (rank(t) < rank(best) ? t : best), null)];
    }),
  );
  const order = (list: Iterable<string>) =>
    [...list].sort((a, b) => rank(specTier.get(a)) - rank(specTier.get(b)) || a.localeCompare(b));
  const all = (allReason: string): Selection => ({
    all: true,
    allReason,
    specs: order(specs),
    features: [],
    reasons: {},
  });

  if (input.changed === null) return all('git diff failed');
  if (input.changed.length === 0) return all('the diff is empty');
  if (specs.length === 0) return all('no spec files found');
  const runAll = input.changed.find(
    (f) => input.configFiles.includes(f) || RUN_ALL.some((re) => re.test(f)),
  );
  if (runAll !== undefined) return all(`${runAll} changed (${RUN_ALL_REASON})`);

  const reasons = new Map<string, string[]>();
  const add = (spec: string, why: string) => {
    const list = reasons.get(spec) ?? [];
    if (!list.includes(why)) list.push(why);
    reasons.set(spec, list);
  };
  const picked = new Map<string, string>(); // feature id → why
  const unknown: { file: string; why: string }[] = [];
  const specSet = new Set(specs);
  const prefix = input.testDir === '.' ? '' : `${input.testDir.replace(/\/$/, '')}/`;
  const inTestDir = (f: string) => f.startsWith(prefix);
  const looksLikeSpec = (f: string) =>
    inTestDir(f) && input.testMatch.some((g) => matchesGlob(f.slice(prefix.length), g));
  let testDirChange = false;

  for (const f of input.changed) {
    if (specSet.has(f)) {
      add(f, 'changed');
      continue;
    }
    if (looksLikeSpec(f)) continue; // S5: a deleted spec
    const importers = inTestDir(f) ? input.importersOf(f) : [];
    if (inTestDir(f)) testDirChange = true;
    for (const s of importers) add(s, `imports ${f} (changed)`);
    if (importers.length > 0) continue;
    const mapped = input.mappings.filter((m) => matchesGlob(f, m.glob)).flatMap((m) => m.features);
    for (const id of mapped) if (!picked.has(id)) picked.set(id, `feature ${id} (${f} changed)`);
    if (mapped.length > 0) continue;
    unknown.push({ file: f, why: inTestDir(f) && prefix !== '' ? ' (no spec imports it)' : '' });
  }

  // S1: a local import that did not resolve may point at the changed testDir file.
  if (testDirChange) {
    for (const u of input.unresolvedLocal) {
      for (const s of input.importersOf(u.from)) {
        add(s, `import of ${u.specifier} in ${u.from} could not be resolved`);
      }
    }
  }

  const used = new Set<string>();
  const addFeature = (f: SelectFeature, why: string) => {
    used.add(f.id);
    for (const s of specs) if (f.testGlobs.some((g) => matchesGlob(s, g))) add(s, why);
  };
  for (const f of features) {
    const why = picked.get(f.id);
    if (why !== undefined) addFeature(f, why);
  }
  for (const f of features) {
    if (f.tier !== null && input.alwaysInclude.includes(f.tier))
      addFeature(f, `always: ${f.tier} feature ${f.id}`);
  }
  const [first] = unknown;
  if (first) {
    const more = unknown.length > 1 ? ` (and ${String(unknown.length - 1)} more)` : '';
    const range = `P0–${input.fallbackOnUnknown}`;
    const why = `unknown change ${first.file}${first.why}${more}: ${range === 'P0–P0' ? 'P0' : range} fallback`;
    for (const f of features) {
      if (f.tier !== null && rank(f.tier) <= rank(input.fallbackOnUnknown)) addFeature(f, why);
    }
  }

  if (reasons.size / specs.length > 0.6) {
    return all(`${String(reasons.size)} of ${String(specs.length)} specs selected (more than 60%)`);
  }
  const chosen = order(reasons.keys());
  return {
    all: false,
    specs: chosen,
    features: features
      .filter((f) => used.has(f.id))
      .sort((a, b) => rank(a.tier) - rank(b.tier) || a.id.localeCompare(b.id))
      .map((f) => f.id),
    reasons: Object.fromEntries(chosen.map((s) => [s, reasons.get(s) ?? []])),
  };
}
