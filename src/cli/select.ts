// bake-verify select (03 §3): which specs to run for a change.
import { dirname, posix, relative, resolve, sep } from 'node:path';
import { Command, Option } from 'commander';
import { defaultConfigPath } from '../adapters/config-file.js';
import { changedFiles } from '../adapters/git.js';
import { buildImportGraph, DEFAULT_TEST_MATCH } from '../adapters/import-graph.js';
import type { Feature } from '../config/schema.js';
import { type Selection, selectSpecs } from '../core/select/select.js';
import { assessProject } from './assess.js';

const testGlobs = (f: Feature) => [
  ...(f.tests ?? []),
  ...f.paths.flatMap((p) => (typeof p === 'string' ? [] : (p.tests ?? []))),
];

export async function selectProject(
  configPath: string,
  opts: { base: string; head: string },
): Promise<{
  selection: Selection;
  warnings: string[];
  features: { id: string; tags: string[]; testGlobs: string[] }[];
}> {
  // Tiers computed now, as assess prints them (decisions.md "Selection", S3).
  const {
    assessments,
    warnings: assessWarnings,
    config,
    features,
  } = await assessProject(configPath);
  const repoPath = resolve(dirname(configPath), config.project.repoPath);
  const toRepo = (abs: string) => relative(repoPath, abs).split(sep).join('/');
  const testMatch = config.select.testMatch ?? DEFAULT_TEST_MATCH;
  const [graph, changed] = await Promise.all([
    buildImportGraph(repoPath, config.project.testDir, { testMatch }),
    changedFiles(repoPath, opts.base, opts.head),
  ]);
  const warnings = assessWarnings.map(
    (w) => `${w.featureId ? `${w.featureId}: ` : ''}${w.message}`,
  );
  if (changed === null) {
    warnings.push(
      `git diff ${opts.base}...${opts.head} failed (unknown ref, or a shallow clone without the base: use fetch-depth: 0)`,
    );
  }
  const tiers = new Map(assessments.map((a) => [a.featureId, a.tier]));
  const list = features.features.map((f) => ({ id: f.id, tags: f.tags, testGlobs: testGlobs(f) }));
  const selection = selectSpecs({
    changed,
    testDir: posix.normalize(config.project.testDir.split(sep).join('/')).replace(/\/$/, ''),
    testMatch,
    specs: graph.specs,
    importersOf: (f) => graph.importersOf(f),
    unresolvedLocal: graph.unresolved.filter((u) => u.kind === 'local'),
    features: list.map((f) => ({
      id: f.id,
      tier: tiers.get(f.id) ?? null,
      testGlobs: f.testGlobs,
    })),
    mappings: config.select.mappings,
    alwaysInclude: config.select.alwaysInclude,
    fallbackOnUnknown: config.select.fallbackOnUnknown,
    configFiles: [toRepo(configPath), toRepo(resolve(dirname(configPath), config.features.file))],
    matchesGlob: (p, g) => posix.matchesGlob(p, g),
  });
  for (const id of selection.features) {
    const f = list.find((x) => x.id === id);
    if (f && !graph.specs.some((s) => f.testGlobs.some((g) => posix.matchesGlob(s, g)))) {
      warnings.push(`${id}: selected, but no spec matches its test globs`);
    }
  }
  return { selection, warnings, features: list };
}

type Rendered = { text: string; note?: string };

/** C1: nothing when everything runs; `npx playwright test` with no files runs the whole suite. */
export function renderFiles(s: Selection): Rendered {
  if (s.all) return { text: '', note: `running everything: ${s.allReason ?? ''}` };
  if (s.specs.length === 0) return { text: '', note: 'nothing selected: running everything' };
  return { text: s.specs.join('\n') };
}

const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** C2: `.*` unless every selected spec has a tag of a feature it belongs to. */
export function renderGrep(
  s: Selection,
  features: readonly { tags: readonly string[]; testGlobs: readonly string[] }[],
): Rendered {
  if (s.all) return { text: '.*', note: `running everything: ${s.allReason ?? ''}` };
  if (s.specs.length === 0) return { text: '.*', note: 'nothing selected: running everything' };
  const tags = new Set<string>();
  for (const spec of s.specs) {
    const own = features
      .filter((f) => f.testGlobs.some((g) => posix.matchesGlob(spec, g)))
      .flatMap((f) => f.tags);
    if (own.length === 0)
      return { text: '.*', note: `${spec} has no feature tag: --grep matches everything` };
    for (const t of own) tags.add(t);
  }
  return { text: [...tags].sort().map(escape).join('|') };
}

export function selectCommand(): Command {
  return new Command('select')
    .description('the specs to run for the changes since --base (03 §3)')
    .requiredOption('--base <ref>', 'branch or commit to compare with, e.g. main')
    .option('--head <ref>', 'the change', 'HEAD')
    .addOption(
      new Option('--format <format>', 'output').choices(['files', 'grep', 'json']).default('files'),
    )
    .option('-c, --config <path>', 'config file', defaultConfigPath())
    .action(
      async (opts: {
        base: string;
        head: string;
        format: 'files' | 'grep' | 'json';
        config: string;
      }) => {
        const { selection, warnings, features } = await selectProject(resolve(opts.config), opts);
        // stdout carries only the selection, so $(bake-verify select …) stays clean.
        for (const w of warnings) console.error(`warning: ${w}`);
        if (opts.format === 'json') {
          console.log(JSON.stringify({ ...selection, warnings }));
          return;
        }
        const out =
          opts.format === 'files' ? renderFiles(selection) : renderGrep(selection, features);
        if (out.note) console.error(`select: ${out.note}`);
        if (out.text !== '') console.log(out.text);
      },
    );
}
