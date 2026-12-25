import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Command } from 'commander';
import { defaultConfigPath, loadProject } from '../adapters/config-file.js';
import { renderDashboardHtml } from '../adapters/dashboard-html.js';
import { openDb, resolveDbPath } from '../adapters/db.js';
import { readFlakyInput } from '../adapters/results-db.js';
import { featureHasTest, tierByTestFile } from '../adapters/test-files.js';
import { buildDashboardProject, type DashboardProject } from '../core/dashboard/model.js';
import type { Tier } from '../core/risk/types.js';
import { assessProject } from './assess.js';
import { shown } from './report.js';

/** One project's dashboard data (03 §4.5): stored results, with tiers from a live assessment. */
export async function dashboardProject(
  configPath: string,
  now: Date,
): Promise<{ project: DashboardProject; warnings: string[] }> {
  const { config, features } = await loadProject(configPath);
  const db = openDb(resolveDbPath(configPath, config));
  let data;
  try {
    data = readFlakyInput(db);
  } finally {
    db.close();
  }
  const name = config.project.name;
  const warnings: string[] = [];
  let tiers = new Map<string, Tier>();
  try {
    const assessed = await assessProject(configPath, now);
    for (const w of assessed.warnings) {
      warnings.push(`${name}: ${w.featureId ? `${w.featureId}: ` : ''}${w.message}`);
    }
    tiers = new Map(assessed.assessments.map((a) => [a.featureId, a.tier]));
  } catch (err) {
    warnings.push(`${name}: tiers are off: could not assess features: ${(err as Error).message}`);
  }
  const byFile = tierByTestFile(features.features, tiers, [
    ...new Set(data.tests.map((t) => t.file)),
  ]);
  for (const t of data.tests) {
    const tier = byFile.get(t.file);
    if (tier !== undefined) t.tier = tier;
  }
  const project = buildDashboardProject({
    projectName: name,
    generatedAt: now.toISOString(),
    config: config.flaky,
    data,
    features: features.features.map((f) => ({
      id: f.id,
      name: f.name,
      tier: tiers.get(f.id) ?? null,
      testIds: data.tests.filter((t) => featureHasTest(f, t.file)).map((t) => t.id),
    })),
  });
  return { project, warnings };
}

export function dashboardCommand(): Command {
  return new Command('dashboard')
    .description('write the local dashboard: one offline HTML page, overwritten on each run')
    .option('-c, --config <path...>', 'config file; repeat for more projects', [
      defaultConfigPath(),
    ])
    .option('--out <file>', 'output file', 'reports/dashboard.html')
    .option('--json', 'machine-readable output')
    .action(async (opts: { config: string[]; out: string; json?: boolean }) => {
      const now = new Date();
      const projects: DashboardProject[] = [];
      const warnings: string[] = [];
      for (const c of opts.config) {
        const one = await dashboardProject(resolve(c), now);
        projects.push(one.project);
        warnings.push(...one.warnings);
      }
      const path = resolve(opts.out);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, renderDashboardHtml({ generatedAt: now.toISOString(), projects }));
      if (opts.json) {
        console.log(JSON.stringify({ written: shown(path), warnings }));
        return;
      }
      for (const w of warnings) console.error(`warning: ${w}`);
      console.log(`wrote ${shown(path)}`);
    });
}
