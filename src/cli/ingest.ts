import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Command } from 'commander';
import { parseAllureResults, readAllureDir, REPEATED_RETRY } from '../adapters/allure.js';
import { defaultConfigPath, loadProject } from '../adapters/config-file.js';
import { openDb, resolveDbPath } from '../adapters/db.js';
import { parsePlaywrightJson } from '../adapters/playwright-json.js';
import { storeReport } from '../adapters/results-db.js';
import type { ParseOptions } from '../adapters/results.js';
import { BakeVerifyError } from '../errors.js';

export interface IngestResult {
  path: string;
  format: 'playwright-json' | 'allure';
  status: 'ingested' | 'already-ingested';
  runId: string;
  tests: number;
  results: number;
  warnings: { message: string }[];
}

export interface IngestOptions {
  commit?: string;
  force?: boolean;
  env?: Record<string, string | undefined>;
}

/**
 * Ingests each path in order, each report in its own transaction (decisions.md "Ingest"): a file is
 * Playwright JSON, a folder is allure-results. Stops at the first error; earlier reports stay.
 */
export async function ingestPaths(
  configPath: string,
  paths: string[],
  opts: IngestOptions = {},
  onResult?: (r: IngestResult) => void,
): Promise<IngestResult[]> {
  const { config } = await loadProject(configPath);
  const parseOpts: ParseOptions = {
    testDir: config.project.testDir,
    ...(opts.commit !== undefined && { commit: opts.commit }),
    ...(opts.env !== undefined && { env: opts.env }),
  };
  const db = openDb(resolveDbPath(configPath, config));
  const done: IngestResult[] = [];
  try {
    for (const path of paths) {
      const kind = await stat(path).then(
        (s) => (s.isDirectory() ? 'allure' : 'playwright-json'),
        () => {
          throw new BakeVerifyError(
            `report not found: ${path}`,
            'Pass a Playwright JSON report file or an allure-results folder.',
          );
        },
      );
      const report =
        kind === 'allure'
          ? parseAllureResults(await readAllureDir(path), parseOpts)
          : parsePlaywrightJson(await readFile(path, 'utf8'), parseOpts);
      const repeated = report.warnings.filter((w) => w.endsWith(REPEATED_RETRY));
      if (repeated.length > 0 && !opts.force) {
        const n = repeated.length;
        throw new BakeVerifyError(
          `${path}: ${String(n)} test${n === 1 ? ' has' : 's have'} the same retry number twice; the folder may contain several runs or --repeat-each`,
          'Clean allure-results before each run, or pass --force to ingest it anyway.',
        );
      }
      const stored = storeReport(db, report);
      const result: IngestResult = {
        path,
        format: kind,
        status: stored.status,
        runId: stored.runId,
        tests: stored.tests,
        results: stored.results,
        warnings: [...report.warnings, ...stored.warnings].map((message) => ({ message })),
      };
      onResult?.(result);
      done.push(result);
    }
  } finally {
    db.close();
  }
  return done;
}

export function ingestCommand(): Command {
  return new Command('ingest')
    .description('load Playwright JSON reports and allure-results folders into the database')
    .argument('<path...>', 'Playwright JSON report files or allure-results folders')
    .option('-c, --config <path>', 'config file', defaultConfigPath())
    .option('--commit <sha>', 'commit SHA of the run (default: CI env, then the report)')
    .option('--force', 'ingest an allure-results folder whose retry numbers repeat')
    .option('--json', 'machine-readable output')
    .action(
      async (
        paths: string[],
        opts: { config: string; commit?: string; force?: boolean; json?: boolean },
      ) => {
        const results = await ingestPaths(
          resolve(opts.config),
          paths,
          {
            ...(opts.commit !== undefined && { commit: opts.commit }),
            ...(opts.force !== undefined && { force: opts.force }),
          },
          (r) => {
            for (const w of r.warnings) console.error(`warning: ${r.path}: ${w.message}`);
            if (opts.json) return;
            console.log(
              r.status === 'ingested'
                ? `ingested  ${r.path}: ${String(r.tests)} tests, ${String(r.results)} results`
                : `already ingested  ${r.path}`,
            );
          },
        );
        if (opts.json) console.log(JSON.stringify(results));
      },
    );
}
