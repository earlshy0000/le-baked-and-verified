// assess --ai: the risk.rationale task (04 §5.4; decisions.md "risk.rationale"). AI only adds
// text: scores and tiers are copied unchanged, and every feature without a grounded answer gets
// the computed sentence, labelled as computed (never as AI).
import { openDb, resolveDbPath } from '../adapters/db.js';
import { sqliteCache } from '../adapters/llm-cache.js';
import { rationaleTemplate } from '../core/risk/rationale.js';
import type { RiskAssessment } from '../core/risk/types.js';
import { ungrounded } from '../llm/grounding.js';
import { preparePrompts } from '../llm/run.js';
import { aiStatus, cacheMode, providerFor } from '../llm/select.js';
import * as rationaleTask from '../llm/tasks/risk-rationale.js';
import { type AskDeps, asker } from './ai-ask.js';
import { type AssessWarning, assessProject } from './assess.js';
import { budget } from './flaky-ai.js';

type Project = Awaited<ReturnType<typeof assessProject>>;

export type AiDeps = AskDeps & {
  numCtx: number;
  /** The model is not ready: ask nothing, give the computed output. */
  skip?: boolean;
  onProgress?: (done: number, total: number) => void;
};

export interface AssessAi {
  model: string;
  promptVersions: Record<string, string>;
  /** Grounded AI answers by feature id. */
  features: Record<string, rationaleTask.Rationale>;
  /** The rule-based sentence for every other feature (A4): computed, not AI. */
  computed: Record<string, string>;
  dropped: { featureId: string; reason: string }[];
}

const COVERAGE: Record<number, string> = {
  1: 'every path has matching tests',
  3: 'some paths have no tests',
  5: 'no matching tests',
};

export async function assessAi(
  project: Pick<Project, 'assessments' | 'features' | 'config'>,
  deps: AiDeps,
): Promise<{ ai: AssessAi; warnings: string[]; stopped: boolean }> {
  const { ask, stopped, warnings, opts } = asker(deps);
  const names = new Map(project.features.features.map((f) => [f.id, f.name]));
  const name = (id: string) => names.get(id) ?? id;
  const settings = project.config.risk;
  const ai: AssessAi = {
    model: deps.provider.model,
    promptVersions: { [rationaleTask.task]: rationaleTask.version },
    features: {},
    computed: {},
    dropped: [],
  };
  const maxInputChars = budget(deps.numCtx, rationaleTask.system);

  for (const [i, a] of project.assessments.entries()) {
    const answer =
      deps.skip === true || stopped()
        ? null
        : await ask(request(a, name(a.featureId), project), maxInputChars);
    if (answer) {
      // Checked against the prompt exactly as the model saw it.
      const user = request(a, name(a.featureId), project).user;
      const prompt = preparePrompts({ system: '', user }, { ...opts, maxInputChars }).user;
      // Every feature in features.yaml, not only those asked about (audit asks P0/P1 only).
      const otherNames = project.features.features
        .filter((f) => f.id !== a.featureId)
        .flatMap((f) => [f.name, f.id]);
      const reason = [answer.rationale, ...answer.questionsForClient]
        .map((t) =>
          ungrounded(t, prompt, {
            tier: a.tier,
            otherNames,
            ...(a.inputs.overrides[0] && { floorFrom: a.inputs.overrides[0].from }),
          }),
        )
        .find((r) => r !== null);
      if (reason === undefined) ai.features[a.featureId] = answer;
      else ai.dropped.push({ featureId: a.featureId, reason });
    }
    if (!ai.features[a.featureId]) {
      ai.computed[a.featureId] = rationaleTemplate(a, settings.tierThresholds);
    }
    deps.onProgress?.(i + 1, project.assessments.length);
  }
  return { ai, warnings: warnings(), stopped: stopped() };
}

/** The one safety-floor override (03 §1.4), in the shape the rationale prompt explains. */
function floorOverride(a: RiskAssessment, floor: number) {
  const o = a.inputs.overrides[0];
  return o === undefined ? null : { from: o.from, dimensions: [...o.dimensions], floor };
}

function request(a: RiskAssessment, name: string, project: Pick<Project, 'config'>) {
  return {
    task: rationaleTask.task,
    promptVersion: rationaleTask.version,
    system: rationaleTask.system,
    user: rationaleTask.buildUser({
      id: a.featureId,
      name,
      impact: a.inputs.impact,
      impactScore: a.impact,
      signals: a.inputs.signals,
      likelihood: a.likelihood,
      score: a.score,
      tier: a.tier,
      thresholds: project.config.risk.tierThresholds,
      override: floorOverride(a, project.config.risk.floorP1IfImpact),
      coverage: COVERAGE[a.inputs.signals.coverageGap] ?? 'unknown',
      cadence: `${a.cadence.runs}; ${a.cadence.failurePolicy}`,
    }),
    schema: rationaleTask.schema,
  };
}

/** The rationale lines under the assess table: AI answers boxed as AI, the rest as computed. */
export function renderRationale(assessments: RiskAssessment[], ai: AssessAi): string {
  const label = `AI-assisted note (${ai.model}, ${rationaleTask.task} ${rationaleTask.version})`;
  const lines = ['Rationale'];
  for (const a of assessments) {
    const answer = ai.features[a.featureId];
    if (answer) {
      lines.push(`${a.featureId}  ${label}`, `  ${answer.rationale}`);
      if (answer.questionsForClient.length > 0) {
        lines.push(`  Ask the client: ${answer.questionsForClient.join(' | ')}`);
      }
    } else {
      lines.push(
        `${a.featureId}  computed (rule-based, no AI answer)`,
        `  ${ai.computed[a.featureId] ?? ''}`,
      );
    }
  }
  return lines.join('\n');
}

/**
 * The AI side of a command: status line, provider and cache around `run`. When the model is not
 * ready, `run` gets `skip` and gives its computed output without asking (and without progress).
 */
export async function aiProject<T>(
  configPath: string,
  opts: { cache: boolean; onProgress?: (done: number, total: number) => void },
  now: Date,
  fetchFn: typeof fetch,
  run: (project: Project, deps: AiDeps) => Promise<{ ai: T; warnings: string[] }>,
): Promise<{ project: Project; ai: T; aiStatus: string | null; warnings: AssessWarning[] }> {
  const project = await assessProject(configPath, now);
  const { config } = project;
  const warnings: AssessWarning[] = [...project.warnings];
  const provider = providerFor(config, { ai: true }, fetchFn);
  const mode = cacheMode(config, { cache: opts.cache });
  const status = await aiStatus(provider, config, mode);
  const deps: AiDeps = {
    provider,
    cacheMode: mode,
    redactDomains: config.project.redactDomains ?? [],
    numCtx: config.llm.numCtx,
  };
  if (!status.ok) {
    warnings.push({ message: status.line });
    const result = await run(project, { ...deps, skip: true });
    return { project, ai: result.ai, aiStatus: null, warnings };
  }
  const db = mode === 'off' ? null : openDb(resolveDbPath(configPath, config));
  try {
    const result = await run(project, {
      ...deps,
      ...(db && { cache: sqliteCache(db) }),
      ...(opts.onProgress && { onProgress: opts.onProgress }),
    });
    warnings.push(...result.warnings.map((message) => ({ message })));
    return { project, ai: result.ai, aiStatus: status.line, warnings };
  } finally {
    db?.close();
  }
}

/** assess with --ai: the same assessment, plus rationale text and the AI status line. */
export function assessAiProject(
  configPath: string,
  opts: { cache: boolean; onProgress?: (done: number, total: number) => void },
  now = new Date(),
  fetchFn: typeof fetch = fetch,
) {
  return aiProject(configPath, opts, now, fetchFn, assessAi);
}
