// assess --ai --suggest (decisions A7, G1): suggested impact ratings, printed for a human to
// review. Nothing is written (not features.yaml, not any other file) and no score or tier changes.
import * as suggestTask from '../llm/tasks/risk-suggest-impact.js';
import { asker } from './ai-ask.js';
import { type AiDeps, aiProject } from './assess-ai.js';
import type { assessProject } from './assess.js';
import { budget } from './flaky-ai.js';

type Project = Awaited<ReturnType<typeof assessProject>>;

export interface AssessSuggest {
  model: string;
  promptVersions: Record<string, string>;
  /** Valid answers by feature id; a feature without one is left out. */
  features: Record<string, suggestTask.Suggestion>;
}

export async function assessSuggest(
  project: Pick<Project, 'assessments' | 'features'>,
  deps: AiDeps,
): Promise<{ ai: AssessSuggest; warnings: string[] }> {
  const { ask, stopped, warnings } = asker(deps);
  const ai: AssessSuggest = {
    model: deps.provider.model,
    promptVersions: { [suggestTask.task]: suggestTask.version },
    features: {},
  };
  const maxInputChars = budget(deps.numCtx, suggestTask.system);
  const features = project.features.features;
  for (const [i, f] of features.entries()) {
    if (deps.skip !== true && !stopped()) {
      const answer = await ask(
        {
          task: suggestTask.task,
          promptVersion: suggestTask.version,
          system: suggestTask.system,
          user: suggestTask.buildUser({
            id: f.id,
            name: f.name,
            description: f.description ?? null,
            paths: f.paths.map((p) => (typeof p === 'string' ? p : p.path)),
          }),
          schema: suggestTask.schema,
        },
        maxInputChars,
      );
      if (answer) ai.features[f.id] = answer;
    }
    deps.onProgress?.(i + 1, features.length);
  }
  return { ai, warnings: warnings() };
}

/** The block under the assess table: current -> suggested per dimension, with reasons. */
export function renderSuggestions(
  project: Pick<Project, 'assessments' | 'features'>,
  ai: AssessSuggest,
): string {
  const lines = [
    `Suggested impact ratings (AI-suggested for review: ${ai.model}, ${suggestTask.task} ${suggestTask.version}; features.yaml is not changed)`,
  ];
  const byId = new Map(project.features.features.map((f) => [f.id, f]));
  for (const { featureId } of project.assessments) {
    const s = ai.features[featureId];
    const current = byId.get(featureId)?.impact;
    lines.push(featureId);
    if (!s || !current) {
      lines.push('  no suggestion (no valid AI answer)');
      continue;
    }
    for (const d of suggestTask.DIMENSIONS) {
      const change = s[d] === current[d] ? ' (same)' : ` -> ${String(s[d])}`;
      const reason = s.reasons[d];
      lines.push(`  ${d} ${String(current[d])}${change}${reason ? `: ${reason}` : ''}`);
    }
    if (s.questionsForClient.length > 0) {
      lines.push(`  Ask the client: ${s.questionsForClient.join(' | ')}`);
    }
  }
  return lines.join('\n');
}

/** assess --ai --suggest: the same assessment, plus suggestions and the AI status line. */
export function assessSuggestProject(
  configPath: string,
  opts: { cache: boolean; onProgress?: (done: number, total: number) => void },
  now = new Date(),
  fetchFn: typeof fetch = fetch,
) {
  return aiProject(configPath, opts, now, fetchFn, assessSuggest);
}
