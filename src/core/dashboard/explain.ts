// Why a test has its status and what to do about it, in words, from the computed numbers only
// (Earl, 2026-12-25). The dashboard never calls the model.
import { CATEGORY_DEFINITIONS, type Category, FIX_HINTS } from '../flaky/categorize.js';
import type { FlakeStatus } from '../flaky/rank.js';
import type { FlakyConfig } from '../flaky/types.js';
import { pct } from '../report/format.js';

export interface ExplainFacts {
  runs: number;
  passed: number;
  retryFlakes: number;
  commitFlakes: number;
  status: FlakeStatus;
  escalate: boolean;
  tier: string | null;
  category: Category | null;
  slow: boolean;
  slowTimeout: boolean;
  p95Ms: number | null;
  suiteMedianP95Ms: number | null;
}

const times = (n: number) => `${String(n)} ${n === 1 ? 'run' : 'runs'}`;

export function explainTest(
  f: ExplainFacts,
  cfg: Omit<FlakyConfig, 'windowDays'>,
): { why: string[]; todo: string[] } {
  const why: string[] = [];
  const todo: string[] = [];
  const flaky = f.retryFlakes + f.commitFlakes;
  // Final attempt failed and no other run of the same commit passed: a real failure.
  const failed = f.runs - f.passed - f.commitFlakes;

  if (f.status === 'insufficient-data') {
    why.push(`Ran in ${times(f.runs)}; it needs ${String(cfg.minRuns)} before it gets a status.`);
  }
  if (flaky === 0) why.push(`Never flaky in ${times(f.runs)}.`);
  else {
    const how = [
      ...(f.retryFlakes > 0 ? [`${String(f.retryFlakes)} failed, then passed on a retry`] : []),
      ...(f.commitFlakes > 0
        ? [`${String(f.commitFlakes)} failed on a commit where another run passed`]
        : []),
    ].join('; ');
    why.push(`Flaky in ${String(flaky)} of ${times(f.runs)} (${pct(flaky / f.runs)}): ${how}.`);
  }
  if (f.status !== 'insufficient-data' && flaky > 0) {
    why.push(
      `Rule: investigate at ${pct(cfg.investigateRate)} or more, quarantine at ${pct(cfg.quarantineRate)} or more, once it has ${times(cfg.minRuns)}. ${pct(flaky / f.runs)} is ${f.status}.`,
    );
  }
  if (f.escalate)
    why.push(`It is a ${f.tier ?? ''} test, so it is listed first in the flaky report.`);
  if (failed > 0) {
    why.push(
      `Failed in ${String(failed)} of ${times(f.runs)}, on the retry too: a real failure, not flakiness.`,
    );
  } else if (flaky === 0) why.push('Passed in every run.');
  if (f.category !== null && flaky > 0) {
    why.push(`Failure type: ${f.category} (${CATEGORY_DEFINITIONS[f.category]})`);
  }
  if (f.slow && f.p95Ms !== null && f.suiteMedianP95Ms !== null) {
    why.push(
      `Slow: 95% of its runs finish within ${String(Math.round(f.p95Ms))} ms, more than 3 times the suite's typical ${String(Math.round(f.suiteMedianP95Ms))} ms.${f.slowTimeout ? ' Slow and timing out together often mean flakiness.' : ''}`,
    );
  }

  if (f.status === 'quarantine') {
    todo.push(
      'Quarantine it: keep it out of the checks that block a merge until it is fixed, and fix it soon.',
    );
  } else if (f.status === 'investigate') {
    todo.push(`Look into it now, before it reaches ${pct(cfg.quarantineRate)}.`);
  } else if (flaky > 0)
    todo.push('Keep an eye on it: it was flaky, but not often enough to act on yet.');
  if (f.category !== null && flaky > 0) todo.push(FIX_HINTS[f.category]);
  if (failed > 0) {
    todo.push(
      'Open the failing runs below the cards (Runs): the product or the test is broken there.',
    );
  }
  if (todo.length === 0) todo.push('Nothing to do.');
  return { why, todo };
}
