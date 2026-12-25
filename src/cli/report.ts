import { isAbsolute, relative, resolve } from 'node:path';
import { Argument, Command, Option } from 'commander';
import { defaultConfigPath, fileSafe } from '../adapters/config-file.js';
import { htmlToPdf } from '../adapters/pdf.js';
import { renderAuditHtml, renderFlakeHtml, renderMonthlyHtml } from '../adapters/report-html.js';
import {
  localDate,
  renderAuditMarkdown,
  renderFlakeMarkdown,
  renderMonthlyMarkdown,
  writeReport,
} from '../adapters/report-markdown.js';
import { buildFlakeModel } from '../core/report/flake.js';
import { buildAuditModel, type AuditInput } from '../core/report/model.js';
import { buildMonthlyModel } from '../core/report/monthly.js';
import { renderReviewChecklist, reviewChecklist } from '../core/report/review.js';
import { BakeVerifyError } from '../errors.js';
import { assessProject, printWarnings } from './assess.js';
import { auditAiProject } from './audit-ai.js';
import { auditSuite } from './audit-suite.js';
import { flakyProject } from './flaky.js';
import { monthlyProject } from './monthly.js';

type Project = Awaited<ReturnType<typeof assessProject>>;

export function auditInput(
  project: Project,
  now: Date,
  suite: AuditInput['suite'] = null,
): AuditInput {
  return {
    suite,
    projectName: project.config.project.name,
    generatedAt: now.toISOString(),
    assessments: project.assessments,
    featureNames: Object.fromEntries(project.features.features.map((f) => [f.id, f.name])),
    settings: project.config.risk,
    warnings: project.warnings,
  };
}

/** Relative to cwd when inside it, else absolute. */
export function shown(path: string): string {
  const rel = relative(process.cwd(), path);
  return rel.startsWith('..') || isAbsolute(rel) ? path : rel;
}

type Format = 'md' | 'html' | 'pdf';

async function render(format: Format, md: () => string, html: () => string) {
  if (format === 'md') return md();
  if (format === 'html') return html();
  return (await htmlToPdf(html())).pdf;
}

async function audit(configPath: string, format: Format, now: Date, ai?: { cache: boolean }) {
  const {
    model,
    warnings,
    aiStatus,
    ai: aiOut,
  } = ai ? await auditWithAi(configPath, ai.cache, now) : await auditComputed(configPath, now);
  if (aiStatus !== null) console.error(aiStatus);
  printWarnings(warnings);
  return {
    name: `audit-${fileSafe(model.projectName)}-${localDate(now)}`,
    content: await render(
      format,
      () => renderAuditMarkdown(model),
      () => renderAuditHtml(model),
    ),
    warnings,
    /** Only with --ai: what the consultant must read before sending (03 §4.4). */
    checklist: aiOut ? renderReviewChecklist(aiOut.review, aiOut.dropped.length) : null,
    ...(aiOut && { ai: aiOut }),
  };
}

async function auditComputed(configPath: string, now: Date) {
  const project = await assessProject(configPath, now);
  const model = buildAuditModel(auditInput(project, now, await auditSuite(configPath, now)));
  return { model, warnings: project.warnings, aiStatus: null, ai: undefined };
}

async function auditWithAi(configPath: string, cache: boolean, now: Date) {
  const tty = process.stderr.isTTY;
  const r = await auditAiProject(
    configPath,
    {
      cache,
      onProgress: (done, total) => {
        if (!tty) return;
        process.stderr.write(
          `\rreport audit --ai: ${String(total)} answers [${String(done)}/${String(total)}]`,
        );
        if (done === total) process.stderr.write('\n');
      },
    },
    now,
  );
  return {
    model: r.model,
    warnings: r.warnings,
    aiStatus: r.aiStatus,
    ai: { used: r.model.ai.used, dropped: r.ai.dropped, review: reviewChecklist(r.model.ai) },
  };
}

async function flake(configPath: string, format: Format, since: string | undefined, now: Date) {
  const result = await flakyProject(configPath, since === undefined ? {} : { since }, now);
  printWarnings(result.warnings);
  if (result.report === null) {
    throw new BakeVerifyError(
      'No test results in the database',
      'Run bake-verify ingest <reports> first (Playwright JSON or allure-results).',
    );
  }
  const model = buildFlakeModel({
    projectName: result.projectName,
    generatedAt: now.toISOString(),
    windowDays: result.windowDays,
    config: result.flaky,
    report: result.report,
    warnings: result.warnings,
  });
  return {
    name: `flake-${fileSafe(result.projectName)}-${localDate(now)}`,
    content: await render(
      format,
      () => renderFlakeMarkdown(model),
      () => renderFlakeHtml(model),
    ),
    warnings: result.warnings,
    checklist: null,
  };
}

async function monthly(configPath: string, format: Format, month: string | undefined, now: Date) {
  const input = await monthlyProject(configPath, month, now);
  printWarnings(input.warnings);
  const model = buildMonthlyModel(input);
  return {
    // Named by the month, not today: one report per month.
    name: `monthly-${fileSafe(input.projectName)}-${input.month}`,
    content: await render(
      format,
      () => renderMonthlyMarkdown(model),
      () => renderMonthlyHtml(model),
    ),
    warnings: input.warnings,
    checklist: null,
  };
}

export function reportCommand(): Command {
  return new Command('report')
    .description('write a report (audit, flake or monthly) as Markdown, HTML or PDF')
    .addArgument(new Argument('<type>', 'report type').choices(['audit', 'flake', 'monthly']))
    .addOption(
      new Option('--format <format>', 'output format').choices(['md', 'html', 'pdf']).default('md'),
    )
    .option('-c, --config <path>', 'config file', defaultConfigPath())
    .option('--out <dir>', 'output folder', 'reports')
    .option('--since <days>', 'flake report window, e.g. 30d (default: flaky.windowDays)')
    .option('--month <YYYY-MM>', 'monthly report month (default: the last complete month)')
    .option(
      '--ai',
      'audit only: add an AI summary and P0/P1 rationale from the local model; off by default',
    )
    .option('--no-ai', 'never call the model (the default; wins if given after --ai)')
    .option('--no-cache', 'ask the model again instead of reusing saved answers (still saves them)')
    .option('--force', 'overwrite an existing report')
    .option('--json', 'machine-readable output')
    .action(
      async (
        type: 'audit' | 'flake' | 'monthly',
        opts: {
          config: string;
          out: string;
          format: Format;
          since?: string;
          month?: string;
          force?: boolean;
          json?: boolean;
          ai?: boolean;
          cache: boolean;
        },
      ) => {
        if (type !== 'flake' && opts.since !== undefined) {
          throw new BakeVerifyError(
            '--since applies to report flake only',
            `Drop --since for report ${type}.`,
          );
        }
        if (type !== 'monthly' && opts.month !== undefined) {
          throw new BakeVerifyError(
            '--month applies to report monthly only',
            `Drop --month for report ${type}.`,
          );
        }
        if (type !== 'audit' && opts.ai === true) {
          throw new BakeVerifyError(
            '--ai applies to report audit only',
            `Drop --ai for report ${type}.`,
          );
        }
        const now = new Date();
        const configPath = resolve(opts.config);
        const report =
          type === 'audit'
            ? await audit(
                configPath,
                opts.format,
                now,
                opts.ai === true ? { cache: opts.cache } : undefined,
              )
            : type === 'flake'
              ? await flake(configPath, opts.format, opts.since, now)
              : await monthly(configPath, opts.format, opts.month, now);
        const path = await writeReport(
          resolve(opts.out),
          `${report.name}.${opts.format}`,
          report.content,
          { force: opts.force === true },
        );
        console.log(
          opts.json
            ? JSON.stringify({
                written: shown(path),
                warnings: report.warnings,
                ...('ai' in report && { ai: report.ai }),
              })
            : report.checklist !== null
              ? `wrote ${shown(path)}\n${report.checklist}`
              : `wrote ${shown(path)}`,
        );
      },
    );
}
