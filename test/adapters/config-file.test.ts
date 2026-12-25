import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONFIG_FILE,
  ensureGitignore,
  FEATURES_FILE,
  loadProject,
  writeTemplates,
} from '../../src/adapters/config-file.js';
import {
  CONFIG_STARTER,
  CONFIG_TEMPLATE,
  FEATURES_STARTER,
  FEATURES_TEMPLATE,
} from '../../src/config/templates.js';
import { checkMappings, parseConfig, parseFeatures } from '../../src/config/schema.js';
import { BakeVerifyError } from '../../src/errors.js';

let dir: string;
/** The full example files (the starters init writes have no features). */
const examples = (d: string) =>
  Promise.all([
    writeFile(join(d, CONFIG_FILE), CONFIG_TEMPLATE),
    writeFile(join(d, FEATURES_FILE), FEATURES_TEMPLATE),
  ]);
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bake-verify-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('writeTemplates', () => {
  it('writes both templates', async () => {
    const written = await writeTemplates(dir, { force: false });
    expect(written).toEqual([join(dir, CONFIG_FILE), join(dir, FEATURES_FILE)]);
    expect(await readFile(join(dir, CONFIG_FILE), 'utf8')).toBe(CONFIG_STARTER);
    expect(await readFile(join(dir, FEATURES_FILE), 'utf8')).toBe(FEATURES_STARTER);
  });

  it('writes files that work as they are: no features, no mappings, examples as comments (Earl, 2026-12-25)', () => {
    const c = parseConfig(CONFIG_STARTER, 'config');
    const f = parseFeatures(FEATURES_STARTER, 'features');
    expect(f.features).toEqual([]);
    expect(c.select.mappings).toEqual([]);
    expect(() => {
      checkMappings(c, f);
    }).not.toThrow();
    expect(FEATURES_STARTER).toContain('#   - id: checkout');
    expect(CONFIG_STARTER).toContain('#   - glob: "src/checkout/**"');
  });

  it('refuses if either file exists, and writes nothing', async () => {
    await writeFile(join(dir, FEATURES_FILE), 'mine');
    await expect(writeTemplates(dir, { force: false })).rejects.toThrow(
      new BakeVerifyError(
        `Already exists: ${FEATURES_FILE}`,
        'Nothing was written. Use --force to overwrite.',
      ),
    );
    expect(await readFile(join(dir, FEATURES_FILE), 'utf8')).toBe('mine');
    await expect(readFile(join(dir, CONFIG_FILE))).rejects.toThrow(/ENOENT/);
  });

  it('inside a git repo: points repoPath at it and names the project after the folder', async () => {
    const repo = join(dir, 'My Shop');
    await mkdir(join(repo, '.git'), { recursive: true });
    await writeTemplates(repo, { force: false });
    const text = await readFile(join(repo, CONFIG_FILE), 'utf8');
    expect(text).toContain('  name: My-Shop\n');
    expect(text).toMatch(/\n {2}repoPath: \. +# this repository/);
    expect(text).toContain('db: ./.bake-verify/My-Shop.sqlite');
    expect(text).not.toContain('../acme-shop');
  });

  it('overwrites with force', async () => {
    await writeFile(join(dir, FEATURES_FILE), 'mine');
    await writeTemplates(dir, { force: true });
    expect(await readFile(join(dir, FEATURES_FILE), 'utf8')).toBe(FEATURES_STARTER);
  });
});

describe('loadProject', () => {
  it('loads the templates, resolving features.file relative to the config', async () => {
    await examples(dir);
    const { config, features } = await loadProject(join(dir, CONFIG_FILE));
    expect(config.project.name).toBe('acme-shop');
    expect(features.features.map((f) => f.id)).toEqual(['checkout', 'profile-edit']);
  });

  it('finds a features file in another folder', async () => {
    await mkdir(join(dir, 'inv'));
    await writeFile(join(dir, 'inv', 'f.yaml'), FEATURES_TEMPLATE);
    await writeFile(
      join(dir, CONFIG_FILE),
      CONFIG_TEMPLATE.replace('file: ./features.yaml', 'file: ./inv/f.yaml'),
    );
    const { features } = await loadProject(join(dir, CONFIG_FILE));
    expect(features.features).toHaveLength(2);
  });

  it('rejects unknown mapping ids on load', async () => {
    await examples(dir);
    await writeFile(
      join(dir, CONFIG_FILE),
      CONFIG_TEMPLATE.replace('features: [profile-edit]', 'features: [login]'),
    );
    await expect(loadProject(join(dir, CONFIG_FILE))).rejects.toThrow(
      'Unknown feature ids in select.mappings: login',
    );
  });

  it('points to init when the config is missing', async () => {
    const err: unknown = await loadProject(join(dir, CONFIG_FILE)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BakeVerifyError);
    expect((err as BakeVerifyError).hint).toContain('bake-verify init');
  });
});

describe('ensureGitignore', () => {
  const LINE = '.bake-verify/*.sqlite';

  it('creates .gitignore with the line when missing', async () => {
    expect(await ensureGitignore(dir)).toBe('created');
    expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe(`${LINE}\n`);
  });

  it('appends the line, adding a newline if the file lacks one', async () => {
    await writeFile(join(dir, '.gitignore'), 'node_modules/');
    expect(await ensureGitignore(dir)).toBe('updated');
    expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe(`node_modules/\n${LINE}\n`);
  });

  it('does not duplicate the line (surrounding spaces and CRLF count as the same line)', async () => {
    await writeFile(join(dir, '.gitignore'), `dist/\r\n  ${LINE}  \r\n`);
    expect(await ensureGitignore(dir)).toBe('unchanged');
    expect(await readFile(join(dir, '.gitignore'), 'utf8')).toBe(`dist/\r\n  ${LINE}  \r\n`);
    expect(await ensureGitignore(dir)).toBe('unchanged');
  });
});

describe('a config written by v0.1.0 init', () => {
  it('still loads, with one warning that llm.fallbackModel is ignored', async () => {
    await examples(dir);
    await writeFile(
      join(dir, CONFIG_FILE),
      await readFile('test/fixtures/config/v0.1.0.suite-health.config.yaml', 'utf8'),
    );
    // Fresh module: the warning is printed once per process.
    vi.resetModules();
    const fresh = await import('../../src/adapters/config-file.js');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const { config } = await fresh.loadProject(join(dir, CONFIG_FILE));
      await fresh.loadProject(join(dir, CONFIG_FILE));
      expect(config.llm.model).toBe('qwen2.5-coder:7b');
      expect(errors.mock.calls).toEqual([
        ['warning: llm.fallbackModel is ignored (no fallback model since v0.3)'],
      ]);
    } finally {
      errors.mockRestore();
    }
  });

  it('prints nothing for the current template', async () => {
    await examples(dir);
    vi.resetModules();
    const fresh = await import('../../src/adapters/config-file.js');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await fresh.loadProject(join(dir, CONFIG_FILE));
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });
});

describe('the old suite-health names', () => {
  const RENAMED =
    'warning: suite-health was renamed to bake-verify; rename suite-health.config.yaml to bake-verify.config.yaml';

  async function fresh() {
    vi.resetModules(); // the warning is printed once per process
    return import('../../src/adapters/config-file.js');
  }

  it('init writes bake-verify.config.yaml and ignores .bake-verify/*.sqlite', async () => {
    const m = await fresh();
    expect(m.CONFIG_FILE).toBe('bake-verify.config.yaml');
    expect(m.GITIGNORE_LINE).toBe('.bake-verify/*.sqlite');
    await m.writeTemplates(dir, { force: false });
    expect(await readFile(join(dir, 'bake-verify.config.yaml'), 'utf8')).toContain(
      'db: ./.bake-verify/',
    );
  });

  it('the default config is the new name, else an old suite-health.config.yaml', async () => {
    const m = await fresh();
    expect(m.defaultConfigPath(dir)).toBe(join(dir, 'bake-verify.config.yaml'));
    await writeFile(join(dir, 'suite-health.config.yaml'), CONFIG_TEMPLATE);
    expect(m.defaultConfigPath(dir)).toBe(join(dir, 'suite-health.config.yaml'));
    await writeFile(join(dir, 'bake-verify.config.yaml'), CONFIG_TEMPLATE);
    expect(m.defaultConfigPath(dir)).toBe(join(dir, 'bake-verify.config.yaml'));
  });

  it('loading suite-health.config.yaml works, with one rename warning', async () => {
    const m = await fresh();
    await examples(dir);
    const old = join(dir, 'suite-health.config.yaml');
    await writeFile(old, CONFIG_TEMPLATE);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await m.loadProject(old);
      await m.loadProject(old);
      expect(errors.mock.calls).toEqual([[RENAMED]]);
      errors.mockClear();
      await m.loadProject(join(dir, 'bake-verify.config.yaml'));
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });
});
