import { existsSync } from 'node:fs';
import { access, appendFile, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
  checkMappings,
  parseConfig,
  parseFeatures,
  type Config,
  type FeatureInventory,
} from '../config/schema.js';
import { CONFIG_TEMPLATE, FEATURES_TEMPLATE } from '../config/templates.js';
import { BakeVerifyError } from '../errors.js';

export const CONFIG_FILE = 'bake-verify.config.yaml';
export const FEATURES_FILE = 'features.yaml';
export const GITIGNORE_LINE = '.bake-verify/*.sqlite';
/** Names from before the rename (decisions.md "Tool name"); still found, with a warning. */
export const LEGACY_CONFIG_FILE = 'suite-health.config.yaml';
export const LEGACY_DATA_DIR = '.suite-health';

export function renamedWarning(from: string, to: string): string {
  return `suite-health was renamed to bake-verify; rename ${from} to ${to}`;
}

/** The default --config: bake-verify.config.yaml, else an old suite-health.config.yaml in dir. */
export function defaultConfigPath(dir = '.'): string {
  const current = join(dir, CONFIG_FILE);
  const legacy = join(dir, LEGACY_CONFIG_FILE);
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

/** A name usable inside a file name: anything outside [A-Za-z0-9._-] becomes "-". */
export function fileSafe(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '-');
}

/** Makes dir/.gitignore ignore the local databases; creates it, never duplicates the line. */
export async function ensureGitignore(dir: string): Promise<'created' | 'updated' | 'unchanged'> {
  const path = join(dir, '.gitignore');
  const current = await readFile(path, 'utf8').catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  });
  if (current === null) {
    await writeFile(path, `${GITIGNORE_LINE}\n`);
    return 'created';
  }
  if (current.split(/\r?\n/).some((line) => line.trim() === GITIGNORE_LINE)) return 'unchanged';
  await appendFile(
    path,
    `${current.endsWith('\n') || current === '' ? '' : '\n'}${GITIGNORE_LINE}\n`,
  );
  return 'updated';
}

async function readText(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new BakeVerifyError(`File not found: ${path}`, 'Run `bake-verify init` to create it.');
    }
    throw err;
  }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

const FALLBACK_IGNORED = 'llm.fallbackModel is ignored (no fallback model since v0.3)';
const warned = new Set<string>();
// Commands load the config more than once (flaky runs assess too): say it once per process.
export function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.error(`warning: ${message}`);
}

/** Loads and validates the config and its features file (resolved relative to the config). */
export async function loadProject(
  configPath: string,
): Promise<{ config: Config; features: FeatureInventory }> {
  const config = parseConfig(await readText(configPath), configPath);
  const featuresPath = resolve(dirname(configPath), config.features.file);
  const features = parseFeatures(await readText(featuresPath), featuresPath);
  checkMappings(config, features);
  if (config.llm.fallbackModel !== undefined) warnOnce(FALLBACK_IGNORED);
  if (basename(configPath) === LEGACY_CONFIG_FILE) {
    warnOnce(renamedWarning(LEGACY_CONFIG_FILE, CONFIG_FILE));
  }
  return { config, features };
}

/** Writes both templates into dir. Without force, writes nothing if either file exists. */
export async function writeTemplates(dir: string, opts: { force: boolean }): Promise<string[]> {
  // In a git checkout (the usual case for npx bake-verify init), analyze this repository.
  const name = fileSafe(basename(resolve(dir)));
  const config = existsSync(join(dir, '.git'))
    ? CONFIG_TEMPLATE.replace('  name: acme-shop\n', `  name: ${name}\n`)
        .replace(
          'repoPath: ../acme-shop            # app/test repo to analyze',
          'repoPath: .                       # this repository',
        )
        .replace('db: ./.bake-verify/acme-shop.sqlite', `db: ./.bake-verify/${name}.sqlite`)
    : CONFIG_TEMPLATE;
  const files: [string, string][] = [
    [join(dir, CONFIG_FILE), config],
    [join(dir, FEATURES_FILE), FEATURES_TEMPLATE],
  ];
  if (!opts.force) {
    const existing = [];
    for (const [path] of files) if (await exists(path)) existing.push(relative(dir, path));
    if (existing.length > 0) {
      throw new BakeVerifyError(
        `Already exists: ${existing.join(', ')}`,
        'Nothing was written. Use --force to overwrite.',
      );
    }
  }
  for (const [path, text] of files) {
    await writeFile(path, text, { flag: opts.force ? 'w' : 'wx' });
  }
  return files.map(([path]) => path);
}
