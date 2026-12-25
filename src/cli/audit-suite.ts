import { loadProject } from '../adapters/config-file.js';
import { openDb, resolveDbPath } from '../adapters/db.js';
import { readFlakyInput } from '../adapters/results-db.js';
import { buildFlakeModel } from '../core/report/flake.js';
import { finals, windowMetrics } from '../core/report/metrics.js';
import type { AuditSuiteInput } from '../core/report/model.js';
import { flakyProject } from './flaky.js';

const DAY_MS = 86_400_000;

/** Audit section 5 (03 §4.1 §5) over flaky.windowDays; null when nothing is ingested. */
export async function auditSuite(configPath: string, now: Date): Promise<AuditSuiteInput | null> {
  const flaky = await flakyProject(configPath, {}, now);
  if (flaky.report === null) return null;
  const { config } = await loadProject(configPath);
  const db = openDb(resolveDbPath(configPath, config));
  let data;
  try {
    data = readFlakyInput(db);
  } finally {
    db.close();
  }
  const from = new Date(now.getTime() - flaky.windowDays * DAY_MS).toISOString();
  const m = windowMetrics(data, finals(data), config.flaky, from, now.toISOString());
  return {
    windowDays: flaky.windowDays,
    runs: m.runs.length,
    passRate: m.passRate,
    flake: buildFlakeModel({
      projectName: flaky.projectName,
      generatedAt: now.toISOString(),
      windowDays: flaky.windowDays,
      config: flaky.flaky,
      report: flaky.report,
      warnings: flaky.warnings,
    }),
  };
}
