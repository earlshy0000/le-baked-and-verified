// report audit --ai (decisions A3–A8): the report.summary bullets for section 1 and the
// risk.rationale for each P0/P1 feature in section 3. AI only adds text; the computed model is
// built first and never changed.
import { type AuditAi, type AuditModel, buildAuditModel } from '../core/report/model.js';
import { groundSummary } from '../llm/grounding.js';
import { preparePrompts } from '../llm/run.js';
import * as rationaleTask from '../llm/tasks/risk-rationale.js';
import * as summaryTask from '../llm/tasks/report-summary.js';
import { asker } from './ai-ask.js';
import { type AiDeps, aiProject, assessAi } from './assess-ai.js';
import type { assessProject } from './assess.js';
import { budget } from './flaky-ai.js';
import { auditSuite } from './audit-suite.js';
import { auditInput } from './report.js';

type Project = Awaited<ReturnType<typeof assessProject>>;

export interface AuditAiResult {
  text: AuditAi;
  dropped: { featureId?: string; bullet?: string; reason: string }[];
}

export async function auditAi(
  project: Project,
  model: AuditModel,
  deps: AiDeps,
): Promise<{ ai: AuditAiResult; warnings: string[] }> {
  const p01 = project.assessments.filter((a) => a.tier === 'P0' || a.tier === 'P1');
  const total = p01.length + 1;
  const progress = (done: number) => deps.onProgress?.(done, total);
  const r = await assessAi(
    { ...project, assessments: p01 },
    { ...deps, onProgress: (done) => progress(done) },
  );
  const used: AuditAi['used'] = [];
  const dropped: AuditAiResult['dropped'] = [...r.ai.dropped];
  const warnings = [...r.warnings];

  let summary: string[] = [];
  if (deps.skip !== true && !r.stopped) {
    const { ask, warnings: summaryWarnings, opts } = asker(deps);
    const user = summaryTask.buildUser(summaryTask.summaryFacts(model));
    const maxInputChars = budget(deps.numCtx, summaryTask.system);
    const answer = await ask(
      {
        task: summaryTask.task,
        promptVersion: summaryTask.version,
        system: summaryTask.system,
        user,
        schema: summaryTask.schema,
      },
      maxInputChars,
    );
    if (answer) {
      // Checked against the prompt exactly as the model saw it.
      const prompt = preparePrompts({ system: '', user }, { ...opts, maxInputChars }).user;
      const features = model.tierTable.map((t) => ({
        id: t.featureId,
        name: t.name,
        tier: t.tier,
      }));
      const g = groundSummary(answer.bullets, prompt, features);
      summary = g.kept;
      dropped.push(...g.dropped);
    }
    warnings.push(...summaryWarnings());
    progress(total);
  }
  if (summary.length > 0) {
    used.push({ task: summaryTask.task, model: deps.provider.model, version: summaryTask.version });
  }

  const name = (id: string) => model.tierTable.find((t) => t.featureId === id)?.name ?? id;
  const rationale = p01.map((a) => {
    const answer = r.ai.features[a.featureId];
    const base = { featureId: a.featureId, name: name(a.featureId), tier: a.tier };
    return answer
      ? {
          ...base,
          source: 'ai' as const,
          text: answer.rationale,
          questions: answer.questionsForClient,
        }
      : {
          ...base,
          source: 'computed' as const,
          text: r.ai.computed[a.featureId] ?? '',
          questions: [],
        };
  });
  if (rationale.some((x) => x.source === 'ai')) {
    used.push({
      task: rationaleTask.task,
      model: deps.provider.model,
      version: rationaleTask.version,
    });
  }
  return { ai: { text: { summary, rationale, used }, dropped }, warnings };
}

/** The audit model with its AI text, for report audit --ai. */
export async function auditAiProject(
  configPath: string,
  opts: { cache: boolean; onProgress?: (done: number, total: number) => void },
  now = new Date(),
  fetchFn: typeof fetch = fetch,
) {
  const result = await aiProject(configPath, opts, now, fetchFn, (project, deps) =>
    auditAi(project, buildAuditModel(auditInput(project, now)), deps),
  );
  const model = buildAuditModel(auditInput(result.project, now, await auditSuite(configPath, now)));
  return { ...result, model: { ...model, ai: result.ai.text } };
}
