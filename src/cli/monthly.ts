import { dirname, resolve } from 'node:path';
import { loadProject } from '../adapters/config-file.js';
import { openDb, resolveDbPath } from '../adapters/db.js';
import { addedFiles } from '../adapters/git.js';
import { isSpecFile } from '../adapters/import-graph.js';
import { readFlakyInput } from '../adapters/results-db.js';
import { tierByTestFile } from '../adapters/test-files.js';
import { buildAuditModel } from '../core/report/model.js';
import type { MonthlyInput } from '../core/report/monthly.js';
import { BakeVerifyError } from '../errors.js';
import { assessProject } from './assess.js';
import { auditInput } from './report.js';

const ym = (d: Date) => `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}`;

/** The report month (M1): --month YYYY-MM, else the last complete one; local-midnight bounds. */
export function monthBounds(month: string | undefined, now: Date) {
  let y = now.getFullYear();
  let m = now.getMonth() - 1; // 0-based: last month
  if (month !== undefined) {
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
    if (!match) {
      throw new BakeVerifyError(
        `--month must be YYYY-MM, got "${month}"`,
        'Use for example --month 2026-11.',
      );
    }
    y = Number(match[1]);
    m = Number(match[2]) - 1;
  }
  const start = new Date(y, m, 1);
  const end = new Date(y, m + 1, 1);
  const prevStart = new Date(y, m - 1, 1);
  if (start > now) {
    throw new BakeVerifyError(
      `${ym(start)} has not started yet`,
      'Pick this month or an earlier one.',
    );
  }
  return {
    month: ym(start),
    previous: ym(prevStart),
    toDate: now < end,
    prevStart: prevStart.toISOString(),
    start: start.toISOString(),
    end: end.toISOString(),
  };
}

/** Everything the monthly report needs (03 §4.2): stored results, tiers, gaps, added specs. */
export async function monthlyProject(configPath: string, month: string | undefined, now: Date) {
  const bounds = monthBounds(month, now);
  const { config, features } = await loadProject(configPath);
  const db = openDb(resolveDbPath(configPath, config));
  let data;
  try {
    data = readFlakyInput(db);
  } finally {
    db.close();
  }
  if (data.runs.length === 0) {
    throw new BakeVerifyError(
      'No test results in the database',
      'Run bake-verify ingest <reports> first (Playwright JSON or allure-results).',
    );
  }

  const warnings: { message: string }[] = [];
  let tiers = new Map<string, MonthlyInput['gaps'][number]['tier']>();
  let gaps: MonthlyInput['gaps'] = [];
  try {
    const project = await assessProject(configPath, now);
    warnings.push(...project.warnings);
    tiers = new Map(project.assessments.map((a) => [a.featureId, a.tier]));
    gaps = buildAuditModel(auditInput(project, now)).coverageGaps.map((g) => ({
      name: g.name,
      tier: g.tier,
      meaning: g.meaning,
    }));
  } catch (err) {
    warnings.push({
      message: `P0 escalation and coverage gaps are off: could not assess features: ${(err as Error).message}`,
    });
  }
  const byFile = tierByTestFile(features.features, tiers, [
    ...new Set(data.tests.map((t) => t.file)),
  ]);
  for (const t of data.tests) {
    const tier = byFile.get(t.file);
    if (tier !== undefined) t.tier = tier;
  }

  const repoPath = resolve(dirname(configPath), config.project.repoPath);
  const added = await addedFiles(repoPath, bounds.start, bounds.end);
  let addedSpecs: MonthlyInput['addedSpecs'] = null;
  if (added === null) warnings.push({ message: 'coverage added is n/a: git log failed' });
  else {
    const specs = added.filter((f) =>
      isSpecFile(f, config.project.testDir, config.select.testMatch),
    );
    const specTiers = tierByTestFile(features.features, tiers, specs);
    addedSpecs = specs.map((file) => ({ file, tier: specTiers.get(file) ?? null }));
  }

  const input: MonthlyInput = {
    projectName: config.project.name,
    generatedAt: now.toISOString(),
    ...bounds,
    config: config.flaky,
    data,
    addedSpecs,
    gaps,
    warnings,
  };
  return input;
}
