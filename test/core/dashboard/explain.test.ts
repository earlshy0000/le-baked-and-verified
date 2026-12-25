import { describe, expect, it } from 'vitest';
import { explainTest, type ExplainFacts } from '../../../src/core/dashboard/explain.js';

const cfg = { minRuns: 5, investigateRate: 0.02, quarantineRate: 0.1 };
const facts = (over: Partial<ExplainFacts> = {}): ExplainFacts => ({
  runs: 50,
  passed: 50,
  retryFlakes: 0,
  commitFlakes: 0,
  status: 'stable',
  escalate: false,
  tier: 'P2',
  category: null,
  slow: false,
  slowTimeout: false,
  p95Ms: 900,
  suiteMedianP95Ms: 800,
  ...over,
});

describe('explainTest', () => {
  it('investigate: commit flakes, the rule, and when to act', () => {
    const e = explainTest(
      facts({ passed: 48, commitFlakes: 2, status: 'investigate', category: 'network' }),
      cfg,
    );
    expect(e.why[0]).toBe(
      'Flaky in 2 of 50 runs (4.0%): 2 failed on a commit where another run passed.',
    );
    expect(e.why[1]).toContain('4.0% is investigate.');
    expect(e.why).not.toContain(expect.stringContaining('real failure'));
    expect(e.todo[0]).toBe('Look into it now, before it reaches 10.0%.');
    expect(e.todo[1]).toMatch(/backend/);
  });

  it('retry and commit flakes together', () => {
    const e = explainTest(
      facts({ passed: 49, retryFlakes: 1, commitFlakes: 1, status: 'investigate' }),
      cfg,
    );
    expect(e.why[0]).toBe(
      'Flaky in 2 of 50 runs (4.0%): 1 failed, then passed on a retry; 1 failed on a commit where another run passed.',
    );
  });

  it('flaky but under the rate: keep an eye on it', () => {
    const e = explainTest(facts({ retryFlakes: 1 }), cfg);
    expect(e.todo).toEqual([
      'Keep an eye on it: it was flaky, but not often enough to act on yet.',
    ]);
  });

  it('slow, and slow with timeouts', () => {
    const slow = explainTest(facts({ slow: true, p95Ms: 3000, suiteMedianP95Ms: 800 }), cfg);
    expect(slow.why).toContain(
      "Slow: 95% of its runs finish within 3000 ms, more than 3 times the suite's typical 800 ms.",
    );
    const both = explainTest(
      facts({ slow: true, slowTimeout: true, p95Ms: 3000, retryFlakes: 1, category: 'timeout' }),
      cfg,
    );
    expect(both.why.at(-1)).toMatch(/Slow and timing out together often mean flakiness\.$/);
  });

  it('few runs: no status yet and no rule line', () => {
    const e = explainTest(
      facts({ runs: 2, passed: 2, retryFlakes: 1, status: 'insufficient-data' }),
      cfg,
    );
    expect(e.why[0]).toBe('Ran in 2 runs; it needs 5 before it gets a status.');
    expect(e.why.some((w) => w.startsWith('Rule:'))).toBe(false);
  });
});
