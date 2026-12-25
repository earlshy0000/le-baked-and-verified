import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildProgram, CLI_NAME, userArgs } from '../../src/cli/index.js';
import pkg from '../../package.json' with { type: 'json' };

function run(argv: string[]): { out: string; code: number | undefined } {
  let out = '';
  const program = buildProgram()
    .exitOverride()
    .configureOutput({ writeOut: (s) => (out += s), writeErr: (s) => (out += s) });
  try {
    program.parse(argv, { from: 'user' });
    return { out, code: 0 };
  } catch (err) {
    return { out, code: (err as { exitCode?: number }).exitCode };
  }
}

describe('cli smoke', () => {
  it('uses the single name constant', () => {
    expect(CLI_NAME).toBe(pkg.name);
  });

  it('--version prints the package version', () => {
    const { out, code } = run(['--version']);
    expect(code).toBe(0);
    expect(out.trim()).toBe(pkg.version);
  });

  it('--help prints usage with the binary name', () => {
    const { out, code } = run(['--help']);
    expect(code).toBe(0);
    expect(out).toContain(`Usage: ${CLI_NAME}`);
  });
});

describe('userArgs', () => {
  it.each([
    [['node', 'cli', '--', '--help'], ['--help']],
    [['node', 'cli', '--help'], ['--help']],
    [
      ['node', 'cli', 'cmd', '--', 'x'],
      ['cmd', '--', 'x'],
    ],
    [['node', 'cli'], []],
  ])('%j -> %j', (argv, expected) => {
    expect(userArgs(argv)).toEqual(expected);
  });
});

// pnpm 10 forwards the `--` in `pnpm dev -- <cmd>`; run the real entrypoint to cover both forms.
describe('entrypoint via tsx', () => {
  it.each([[['--', '--help']], [['--help']]])('%j exits 0 with usage', (args) => {
    const out = execFileSync('node_modules/.bin/tsx', ['src/cli/index.ts', ...args], {
      encoding: 'utf8',
    });
    expect(out).toContain(`Usage: ${CLI_NAME}`);
  });
});

describe('init via tsx', () => {
  const tsx = resolve('node_modules/.bin/tsx');
  const entry = resolve('src/cli/index.ts');

  it('writes the templates, then refuses to overwrite with a hint', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'bake-verify-init-'));
    try {
      const first = spawnSync(tsx, [entry, 'init', '--json'], { cwd, encoding: 'utf8' });
      expect(first.status).toBe(0);
      expect(JSON.parse(first.stdout)).toEqual({
        written: ['bake-verify.config.yaml', 'features.yaml'],
        gitignore: 'created',
      });
      expect(readFileSync(join(cwd, '.gitignore'), 'utf8')).toBe('.bake-verify/*.sqlite\n');

      const second = spawnSync(tsx, [entry, 'init'], { cwd, encoding: 'utf8' });
      expect(second.status).toBe(1);
      expect(second.stderr).toContain(
        'error: Already exists: bake-verify.config.yaml, features.yaml\n',
      );
      expect(second.stderr).toContain('hint: Nothing was written. Use --force to overwrite.');

      const forced = spawnSync(tsx, [entry, 'init', '--force'], { cwd, encoding: 'utf8' });
      expect(forced.status).toBe(0);
      expect(forced.stdout).toContain('created features.yaml');
      expect(forced.stdout).toContain('.gitignore already ignores .bake-verify/*.sqlite');
      expect(readFileSync(join(cwd, '.gitignore'), 'utf8')).toBe('.bake-verify/*.sqlite\n');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
