// bake-verify doctor (04 §8): checks the setup, in order, without writing anything.
import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Command } from 'commander';
import { z } from 'zod';
import { defaultConfigPath, loadProject } from '../adapters/config-file.js';
import { migrationStatus, resolveDbPath } from '../adapters/db.js';
import type { Config } from '../config/schema.js';
import { BakeVerifyError } from '../errors.js';
import { OllamaProvider } from '../llm/ollama.js';
import { runTask } from '../llm/run.js';

const pkg = createRequire(import.meta.url)('../../package.json') as { engines: { node: string } };
const run = promisify(execFile);

export type CheckStatus = 'PASS' | 'WARN' | 'FAIL' | 'SKIP';
export interface Check {
  name: string;
  status: CheckStatus;
  /** AI checks only warn: the tool works without AI (04 §8). */
  ai: boolean;
  detail: string;
  fix?: string;
}

export interface DoctorDeps {
  fetchFn: typeof fetch;
  nodeVersion: string;
  /** An answer slower than this suggests a smaller model (04 §8: 20 s). */
  slowMs: number;
}

const check = (
  name: string,
  status: CheckStatus,
  ai: boolean,
  detail: string,
  fix?: string,
): Check => ({
  name,
  status,
  ai,
  detail,
  ...(fix !== undefined && { fix }),
});

/** ">=24.15" against "24.24.0": major and minor only, as engines states them. */
function nodeOk(version: string, range: string): boolean {
  const need = /^>=(\d+)\.(\d+)/.exec(range);
  const have = /^(\d+)\.(\d+)/.exec(version);
  if (!need || !have) return false;
  const [hMajor, hMinor] = [Number(have[1]), Number(have[2])];
  const [nMajor, nMinor] = [Number(need[1]), Number(need[2])];
  return hMajor > nMajor || (hMajor === nMajor && hMinor >= nMinor);
}

async function gitCheck(repoPath: string): Promise<Check> {
  try {
    await run('git', ['--version']);
  } catch {
    return check('git', 'FAIL', false, 'git not found', 'Install git and make sure it is on PATH.');
  }
  try {
    await run('git', ['-C', repoPath, 'rev-parse', '--is-inside-work-tree']);
  } catch {
    return check(
      'git',
      'FAIL',
      false,
      `${repoPath} is not a git repository`,
      'Point project.repoPath at the app or test repository (a git checkout).',
    );
  }
  const shallow = (
    await run('git', ['-C', repoPath, 'rev-parse', '--is-shallow-repository'])
  ).stdout.trim();
  return shallow === 'true'
    ? check(
        'git',
        'WARN',
        false,
        `${repoPath} is a shallow clone: churn is incomplete`,
        'Fetch the full history (fetch-depth: 0 in CI).',
      )
    : check('git', 'PASS', false, repoPath);
}

/** Nearest existing folder of a path, to see whether the database could be created there. */
async function writable(path: string): Promise<boolean> {
  for (let p = path; ; p = dirname(p)) {
    try {
      await access(p, constants.F_OK);
      return await access(p, constants.W_OK).then(
        () => true,
        () => false,
      );
    } catch {
      if (dirname(p) === p) return false;
    }
  }
}

async function databaseCheck(configPath: string, config: Config): Promise<Check> {
  const path = resolveDbPath(configPath, config);
  if (!(await writable(path))) {
    return check(
      'database',
      'FAIL',
      false,
      `${path} is not writable`,
      'Fix the folder permissions or set db: to a writable path.',
    );
  }
  const { exists, pending, unknown } = migrationStatus(path);
  if (!exists)
    return check(
      'database',
      'PASS',
      false,
      `${path} (not created yet: the first ingest creates it)`,
    );
  if (unknown.length > 0) {
    return check(
      'database',
      'FAIL',
      false,
      `${path} is from a newer bake-verify`,
      `Update bake-verify: this database has migration ${unknown.join(', ')}, which this version does not know.`,
    );
  }
  if (pending.length > 0) {
    const n = pending.length;
    return check(
      'database',
      'WARN',
      false,
      `${path}: ${String(n)} migration${n === 1 ? '' : 's'} pending (${pending.join(', ')})`,
      'Any command that uses the database applies them.',
    );
  }
  return check('database', 'PASS', false, `${path}, migrations current`);
}

async function aiChecks(config: Config, deps: DoctorDeps): Promise<Check[]> {
  const skip = (name: string, why: string) => check(name, 'SKIP', true, why);
  if (!config.llm.enabled) {
    return [
      skip('ollama', 'AI off (llm.enabled: false)'),
      skip('model', 'AI off'),
      skip('generation', 'AI off'),
    ];
  }
  const { host, model } = config.llm;
  const provider = new OllamaProvider({ ...config.llm, timeoutMs: 30_000 }, deps.fetchFn);
  const out: Check[] = [];
  const version = await provider.version();
  if (!version.ok) {
    return [
      check(
        'ollama',
        'WARN',
        true,
        `Ollama not reachable at ${host}`,
        'Start it with "ollama serve" or open the Ollama app.',
      ),
      skip('model', 'needs Ollama'),
      skip('generation', 'needs Ollama'),
    ];
  }
  out.push(check('ollama', 'PASS', true, `Ollama ${version.version} at ${host}`));
  const health = await provider.health();
  if (!health.ok) {
    out.push(
      check('model', 'WARN', true, `${model} not pulled`, `ollama pull ${model}`),
      skip('generation', 'needs the model'),
    );
    return out;
  }
  out.push(check('model', 'PASS', true, `${model} pulled`));
  if (config.llm.fallbackModel !== undefined) {
    out.push(
      check(
        'fallback model',
        'WARN',
        true,
        'llm.fallbackModel is ignored (no fallback model since v0.3)',
        'Remove llm.fallbackModel from the config.',
      ),
    );
  }
  const load = await provider.warmUp();
  const loadMs = load.ok ? load.ms : 0;
  const answer = await runTask(
    provider,
    {
      task: 'doctor',
      promptVersion: 'v1',
      system: 'You check that structured output works.',
      user: 'Reply with ok set to true.',
      schema: z.object({ ok: z.boolean() }),
    },
    { cacheMode: 'off' },
  );
  if (!answer.ok) {
    out.push(
      check(
        'generation',
        'WARN',
        true,
        `${model}: ${answer.reason}${answer.detail ? ` (${answer.detail})` : ''}`,
        'Check the model with: ollama run ' + model,
      ),
    );
    return out;
  }
  const detail = `${model} loaded in ${String(loadMs)} ms, answered in ${String(answer.ms)} ms`;
  out.push(
    answer.ms > deps.slowMs
      ? check(
          'generation',
          'WARN',
          true,
          detail,
          'Answers this slow make flaky --ai take long: try a smaller model (llm.model).',
        )
      : check('generation', 'PASS', true, detail),
  );
  return out;
}

export async function runDoctor(
  configPath: string,
  partial: Partial<DoctorDeps> = {},
): Promise<{ checks: Check[]; exitCode: number }> {
  const deps: DoctorDeps = {
    fetchFn: fetch,
    nodeVersion: process.versions.node,
    slowMs: 20_000,
    ...partial,
  };
  const range = pkg.engines.node;
  const checks: Check[] = [
    nodeOk(deps.nodeVersion, range)
      ? check('node', 'PASS', false, `Node ${deps.nodeVersion} (needs ${range})`)
      : check(
          'node',
          'FAIL',
          false,
          `Node ${deps.nodeVersion}; bake-verify needs ${range}`,
          'Install Node 24 LTS (the repo has .nvmrc: nvm use or fnm use).',
        ),
  ];
  let config: Config | null = null;
  try {
    config = (await loadProject(configPath)).config;
    checks.push(check('config', 'PASS', false, configPath));
  } catch (err) {
    const e = err as Error;
    checks.push(
      check(
        'config',
        'FAIL',
        false,
        e.message,
        err instanceof BakeVerifyError ? err.hint : undefined,
      ),
    );
  }
  if (config === null) {
    for (const [name, ai] of [
      ['git', false],
      ['database', false],
      ['ollama', true],
      ['model', true],
      ['generation', true],
    ] as const) {
      checks.push(check(name, 'SKIP', ai, 'needs the config'));
    }
  } else {
    checks.push(await gitCheck(resolve(dirname(configPath), config.project.repoPath)));
    checks.push(await databaseCheck(configPath, config));
    checks.push(...(await aiChecks(config, deps)));
  }
  const failed = checks.some((c) => c.status === 'FAIL' && !c.ai);
  return { checks, exitCode: failed ? 1 : 0 };
}

export function renderDoctor(checks: Check[]): string {
  const width = Math.max(...checks.map((c) => c.name.length));
  return checks
    .flatMap((c) => [
      `${c.status.padEnd(4)}  ${c.name.padEnd(width)}  ${c.detail}`,
      ...(c.fix ? [`      fix: ${c.fix}`] : []),
    ])
    .join('\n');
}

export function doctorCommand(): Command {
  return new Command('doctor')
    .description('check Node, git, the database and Ollama (04 §8)')
    .option('-c, --config <path>', 'config file', defaultConfigPath())
    .option('--json', 'machine-readable output')
    .action(async (opts: { config: string; json?: boolean }) => {
      const { checks, exitCode } = await runDoctor(resolve(opts.config));
      console.log(
        opts.json ? JSON.stringify({ checks, ok: exitCode === 0 }) : renderDoctor(checks),
      );
      process.exitCode = exitCode;
    });
}
