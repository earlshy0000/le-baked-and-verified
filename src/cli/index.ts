#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { createRequire } from 'node:module';
import { relative } from 'node:path';
import { ensureGitignore, GITIGNORE_LINE, writeTemplates } from '../adapters/config-file.js';
import { assessCommand } from './assess.js';
import { dashboardCommand } from './dashboard.js';
import { doctorCommand } from './doctor.js';
import { flakyCommand } from './flaky.js';
import { ingestCommand } from './ingest.js';
import { reportCommand } from './report.js';
import { selectCommand } from './select.js';
import { BakeVerifyError } from '../errors.js';

/** Binary name. Rename the tool here and in package.json (docs/decisions.md). */
export const CLI_NAME = 'bake-verify';

// Resolves from both src/cli (tsx) and dist/cli (built), which sit at the same depth.
const pkg = createRequire(import.meta.url)('../../package.json') as { version: string };

export function buildProgram(): Command {
  return new Command(CLI_NAME)
    .description(
      'Local-first QA toolkit: risk tiers, flakiness, test selection and reports for Playwright suites',
    )
    .version(pkg.version, '-v, --version')
    .addCommand(initCommand())
    .addCommand(assessCommand())
    .addCommand(ingestCommand())
    .addCommand(flakyCommand())
    .addCommand(reportCommand())
    .addCommand(selectCommand())
    .addCommand(dashboardCommand())
    .addCommand(doctorCommand());
}

function initCommand(): Command {
  return new Command('init')
    .description('write bake-verify.config.yaml and features.yaml templates here')
    .option('--force', 'overwrite existing files')
    .option('--json', 'machine-readable output')
    .action(async (opts: { force?: boolean; json?: boolean }) => {
      const written = await writeTemplates(process.cwd(), { force: opts.force === true });
      const gitignore = await ensureGitignore(process.cwd());
      const names = written.map((p) => relative(process.cwd(), p));
      const note =
        gitignore === 'unchanged'
          ? `.gitignore already ignores ${GITIGNORE_LINE}`
          : `${gitignore} .gitignore (ignores ${GITIGNORE_LINE})`;
      console.log(
        opts.json
          ? JSON.stringify({ written: names, gitignore })
          : [...names.map((n) => `created ${n}`), note].join('\n'),
      );
    });
}

/** User args from process.argv, minus a leading `--` that pnpm 10 forwards from `pnpm dev -- <cmd>`. */
export function userArgs(argv: string[]): string[] {
  const args = argv.slice(2);
  return args[0] === '--' ? args.slice(1) : args;
}

function isEntrypoint(): boolean {
  const argv1 = process.argv[1];
  if (argv1 === undefined) return false;
  return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
}

if (isEntrypoint()) {
  // `bake-verify … | head` closes stdout early; that is not an error.
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'EPIPE') throw err;
    process.exit(0);
  });
  buildProgram()
    .parseAsync(userArgs(process.argv), { from: 'user' })
    .catch((err: unknown) => {
      if (!(err instanceof BakeVerifyError)) throw err;
      console.error(`error: ${err.message}`);
      if (err.hint) console.error(`hint: ${err.hint}`);
      process.exitCode = 1;
    });
}
