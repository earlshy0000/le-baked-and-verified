// pnpm eval --task flaky.categorize|flaky.root-cause|risk.rationale|report.summary|risk.suggest-impact [--model m] [--host h] (04 §9). Needs local Ollama.
import {
  CASE_FILES,
  categorizeCase,
  loadCases,
  rationaleCase,
  rootCauseCase,
  suggestCase,
  summaryCase,
} from './cases.js';
import { evaluate, parseEvalArgs, renderSummary, summarize } from './harness.js';
import * as categorize from '../../src/llm/tasks/flaky-categorize.js';
import * as rootCause from '../../src/llm/tasks/flaky-root-cause.js';
import * as rationale from '../../src/llm/tasks/risk-rationale.js';
import * as summary from '../../src/llm/tasks/report-summary.js';
import * as suggest from '../../src/llm/tasks/risk-suggest-impact.js';

try {
  const { task, model, host } = parseEvalArgs(process.argv.slice(2), process.env);
  const opts = { host, model, numCtx: 8192 };
  const results =
    task === 'flaky.categorize'
      ? await evaluate(task, loadCases(CASE_FILES[task], categorizeCase), opts)
      : task === 'flaky.root-cause'
        ? await evaluate(task, loadCases(CASE_FILES[task], rootCauseCase), opts)
        : task === 'risk.rationale'
          ? await evaluate(task, loadCases(CASE_FILES[task], rationaleCase), opts)
          : task === 'report.summary'
            ? await evaluate(task, loadCases(CASE_FILES[task], summaryCase), opts)
            : await evaluate(task, loadCases(CASE_FILES[task], suggestCase), opts);
  const version = {
    'flaky.categorize': categorize.version,
    'flaky.root-cause': rootCause.version,
    'risk.rationale': rationale.version,
    'report.summary': summary.version,
    'risk.suggest-impact': suggest.version,
  }[task];
  const date = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
  console.log(renderSummary(task, version, model, summarize(results), date));
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
