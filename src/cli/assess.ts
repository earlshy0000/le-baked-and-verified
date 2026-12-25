import { dirname, resolve } from 'node:path';
import { Command } from 'commander';
import { defaultConfigPath, loadProject } from '../adapters/config-file.js';
import { churnByFeature } from '../adapters/git.js';
import { coverageInput, listTestFiles } from '../adapters/test-files.js';
import { assessRisk } from '../core/risk/score.js';
import { fixed, overrideNote } from '../core/report/format.js';
import type { RiskAssessment } from '../core/risk/types.js';
import type { Config, FeatureInventory } from '../config/schema.js';
import { withAi } from '../llm/attach.js';
import { assessAiProject, renderRationale } from './assess-ai.js';
import { assessSuggestProject, renderSuggestions } from './assess-suggest.js';
import { BakeVerifyError } from '../errors.js';

export interface AssessWarning {
  featureId?: string;
  message: string;
}

/** Loads the project, gathers churn and test coverage, and scores every feature (03 §1). */
export async function assessProject(
  configPath: string,
  now = new Date(),
): Promise<{
  assessments: RiskAssessment[];
  warnings: AssessWarning[];
  config: Config;
  features: FeatureInventory;
}> {
  const { config, features } = await loadProject(configPath);
  // Right after init there are no features: nothing to score, so no git or test-folder checks.
  if (features.features.length === 0) return { assessments: [], warnings: [], config, features };
  const repoPath = resolve(dirname(configPath), config.project.repoPath);
  const [churn, testFiles] = await Promise.all([
    churnByFeature({
      repoPath,
      mappings: config.select.mappings,
      featureIds: features.features.map((f) => f.id),
      windowDays: config.risk.churnWindowDays,
      now,
    }),
    listTestFiles(repoPath, config.project.testDir),
  ]);
  const lines = new Map(churn.churn.map((c) => [c.id, c.lines]));
  const result = assessRisk(
    features.features.map((f) => ({
      id: f.id,
      impact: f.impact,
      complexity: f.complexity,
      defectsLast90d: f.defectsLast90d,
      churnLines: lines.get(f.id) ?? null,
      coverage: coverageInput(f, testFiles),
    })),
    config.risk,
  );
  return {
    assessments: sortAssessments(result.assessments),
    warnings: [...churn.warnings.map((message) => ({ message })), ...result.warnings],
    config,
    features,
  };
}

/** Tier P0 → P3, then score descending, then feature id. */
export function sortAssessments(assessments: RiskAssessment[]): RiskAssessment[] {
  return [...assessments].sort(
    (a, b) =>
      a.tier.localeCompare(b.tier) || b.score - a.score || a.featureId.localeCompare(b.featureId),
  );
}

export function formatTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]?.length ?? 0)));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => c.padEnd(widths[i] ?? 0))
      .join('  ')
      .trimEnd();
  return [line(headers), line(widths.map((w) => '-'.repeat(w))), ...rows.map(line)].join('\n');
}

/** Human table; display rounding only (decisions.md: tiers use the unrounded score). */
export const NO_FEATURES =
  'No features yet. To get risk tiers, add your most important features to features.yaml (an example is in its comments).';

export function renderTable(assessments: RiskAssessment[]): string {
  if (assessments.length === 0) return NO_FEATURES;
  return formatTable(
    ['Feature', 'Impact', 'Likelihood', 'Score', 'Tier', 'Cadence', 'Override'],
    assessments.map((a) => [
      a.featureId,
      fixed(a.impact, 2),
      fixed(a.likelihood, 2),
      fixed(a.score, 1),
      a.tier,
      a.cadence.runs,
      overrideNote(a.inputs.overrides) ?? '-',
    ]),
  );
}

export function printWarnings(warnings: AssessWarning[]): void {
  for (const w of warnings) {
    console.error(`warning: ${w.featureId ? `${w.featureId}: ` : ''}${w.message}`);
  }
}

export function assessCommand(): Command {
  return new Command('assess')
    .description('risk-score features into tiers and cadence')
    .option('-c, --config <path>', 'config file', defaultConfigPath())
    .option('--json', 'machine-readable output (full precision)')
    .option('--ai', 'add a rationale per feature from the local model (Ollama); off by default')
    .option('--no-ai', 'never call the model (the default; wins if given after --ai)')
    .option('--no-cache', 'ask the model again instead of reusing saved answers (still saves them)')
    .option(
      '--suggest',
      'with --ai: print suggested impact ratings for review instead of the rationale (never writes features.yaml)',
    )
    .action(
      async (opts: {
        config: string;
        json?: boolean;
        ai?: boolean;
        cache: boolean;
        suggest?: boolean;
      }) => {
        if (opts.suggest === true && opts.ai !== true) {
          throw new BakeVerifyError('--suggest needs --ai', 'Run assess --ai --suggest.');
        }
        if (opts.ai !== true) {
          const { assessments, warnings } = await assessProject(resolve(opts.config));
          printWarnings(warnings);
          console.log(
            opts.json ? JSON.stringify({ assessments, warnings }) : renderTable(assessments),
          );
          return;
        }
        const tty = process.stderr.isTTY;
        const progress = (done: number, total: number) => {
          if (!tty) return;
          process.stderr.write(
            `\rassess --ai${opts.suggest === true ? ' --suggest' : ''}: ${String(total)} features [${String(done)}/${String(total)}]`,
          );
          if (done === total) process.stderr.write('\n');
        };
        if (opts.suggest === true) {
          const r = await assessSuggestProject(resolve(opts.config), {
            cache: opts.cache,
            onProgress: progress,
          });
          printWarnings(r.warnings);
          if (r.aiStatus !== null) console.error(r.aiStatus);
          console.log(
            opts.json
              ? JSON.stringify({
                  assessments: r.project.assessments,
                  suggestions: r.ai.features,
                  ai: { model: r.ai.model, promptVersions: r.ai.promptVersions },
                  warnings: r.warnings,
                })
              : `${renderTable(r.project.assessments)}\n\n${renderSuggestions(r.project, r.ai)}`,
          );
          return;
        }
        const { project, ai, aiStatus, warnings } = await assessAiProject(resolve(opts.config), {
          cache: opts.cache,
          onProgress: progress,
        });
        printWarnings(warnings);
        if (aiStatus !== null) console.error(aiStatus);
        const { assessments } = project;
        console.log(
          opts.json
            ? JSON.stringify({
                assessments: assessments.map((a) => {
                  const answer = ai.features[a.featureId];
                  return answer ? withAi(a, answer) : a;
                }),
                computedRationale: ai.computed,
                ai: { model: ai.model, promptVersions: ai.promptVersions, dropped: ai.dropped },
                warnings,
              })
            : `${renderTable(assessments)}\n\n${renderRationale(assessments, ai)}`,
        );
      },
    );
}
