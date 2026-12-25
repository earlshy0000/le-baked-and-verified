import { describe, expect, it } from 'vitest';
import {
  type Computed,
  contradiction,
  groundRootCause,
  groundSummary,
  ungrounded,
} from '../../src/llm/grounding.js';
import type { RootCause } from '../../src/llm/tasks/flaky-root-cause.js';

// 9 of 60 runs: 15.0%, Wilson 0.081.
const computed: Computed = { tier: 'P0', flakeRate: 0.15, wilson: 0.081, flakyRuns: 9, runs: 60 };
const prompt = [
  'Test: checkout › pays by card (tests/checkout/payment.spec.ts)',
  'Tier: P0',
  'Flake rate: 15.0% (9 of 60 runs), rule-based category: timeout',
  'Duration p50=2950ms p95=30000ms',
  '--- error 1 ---',
  'Error: Test timeout of 30000ms exceeded. Progress 100% at step 3/7',
  "waiting for getByRole('button', { name: 'Pay' })",
].join('\n');

const answer = (over: Partial<RootCause> = {}): RootCause => ({
  likelyCause: 'animation-or-timing',
  explanation: 'The Pay button is not ready within 30000ms in 15% of runs (9/60).',
  suggestedFix: 'Wait for the button to be enabled before clicking.',
  evidence: ["waiting for getByRole('button', { name: 'Pay' })"],
  confidence: 'medium',
  ...over,
});

describe('contradiction (decisions.md "AI contradiction check")', () => {
  it('allows numbers that are not rates, counts or tiers', () => {
    expect(
      contradiction('Raise the timeout to 60000ms, retry 3 times.', prompt, computed),
    ).toBeNull();
  });

  it('allows the computed rate, at the precision written, and the Wilson bound', () => {
    expect(contradiction('15% of runs', prompt, computed)).toBeNull();
    expect(contradiction('15.0% of runs', prompt, computed)).toBeNull();
    expect(contradiction('8.1% at the lower bound', prompt, computed)).toBeNull();
    expect(contradiction('8% at the lower bound', prompt, computed)).toBeNull();
  });

  it('allows a percentage that appears in the input', () => {
    expect(contradiction('It stops at 100%.', prompt, computed)).toBeNull();
  });

  it('flags a percentage that is not a computed rate', () => {
    expect(contradiction('It fails in 50% of runs.', prompt, computed)).toBe(
      'rate 50% does not match the computed rate 15.0%',
    );
    expect(contradiction('It fails in 15.5% of runs.', prompt, computed)).toBe(
      'rate 15.5% does not match the computed rate 15.0%',
    );
  });

  it('allows the computed count and counts from the input; flags any other', () => {
    expect(contradiction('9/60 runs flaked; 9 of 60 runs.', prompt, computed)).toBeNull();
    expect(contradiction('It stopped at step 3/7.', prompt, computed)).toBeNull();
    expect(contradiction('5/60 runs flaked.', prompt, computed)).toBe(
      'count 5/60 does not match the computed 9/60',
    );
    expect(contradiction('It failed 3 of 10 runs.', prompt, computed)).toBe(
      'count 3/10 does not match the computed 9/60',
    );
  });

  it('flags a tier other than the computed one', () => {
    expect(contradiction('This is really a P3 test.', prompt, computed)).toBe(
      'tier P3 is not the computed tier P0',
    );
    expect(contradiction('As a P0 test it gates releases.', prompt, computed)).toBeNull();
    expect(contradiction('A P1 test.', prompt, { ...computed, tier: null })).toBe(
      'tier P1 is not the computed tier none',
    );
  });
});

describe('groundRootCause', () => {
  it('keeps a grounded answer as is, even with a new timeout value in the fix', () => {
    const a = answer({ suggestedFix: 'Raise the timeout to 60000ms and wait for the button.' });
    expect(groundRootCause(a, prompt, computed)).toEqual({ ok: true, answer: a });
  });

  it('downgrades confidence to low when no evidence appears in the input (04 §7.3)', () => {
    const made = answer({ evidence: ['the server crashed'], confidence: 'high' });
    expect(groundRootCause(made, prompt, computed)).toEqual({
      ok: true,
      answer: { ...made, confidence: 'low' },
    });
    expect(groundRootCause(answer({ evidence: [] }), prompt, computed)).toMatchObject({
      answer: { confidence: 'low' },
    });
  });

  it('matches evidence case-insensitively', () => {
    expect(
      groundRootCause(answer({ evidence: ['TEST TIMEOUT OF 30000MS'] }), prompt, computed),
    ).toMatchObject({ answer: { confidence: 'medium' } });
  });

  it('drops the answer when the explanation or the fix contradicts a computed value', () => {
    expect(
      groundRootCause(answer({ suggestedFix: 'It fails 50% of the time.' }), prompt, computed),
    ).toEqual({
      ok: false,
      reason: 'rate 50% does not match the computed rate 15.0%',
    });
    expect(groundRootCause(answer({ explanation: 'A P2 test.' }), prompt, computed)).toEqual({
      ok: false,
      reason: 'tier P2 is not the computed tier P0',
    });
  });
});

describe('ungrounded (04 §7.3, decisions A5: rationale and summary text)', () => {
  const prompt = [
    'Feature: Checkout & payment (checkout)',
    'Impact score (weighted, 1-5): 4.50',
    'Risk score = impact × likelihood (1-25): 18.90',
    'Tier: P0 (P0 at 16 or more, P1 at 10, P2 at 5)',
    'Coverage: 2 of 3 paths have tests',
  ].join('\n');
  const check = (text: string) =>
    ungrounded(text, prompt, { tier: 'P0', otherNames: ['Admin users', 'search'] });

  it('allows numbers from the prompt at the precision written, and tiers named in it', () => {
    expect(
      check('Checkout scores 18.9 (impact 4.5), above the P0 line of 16; P1 starts at 10.'),
    ).toBeNull();
    expect(check('About 19 out of 25, and 2 of 3 paths are tested.')).toBeNull();
    expect(check('Checkout is a P0 feature.')).toBeNull();
  });

  it('flags a number the prompt does not have', () => {
    expect(check('It scores 19.4.')).toBe('number 19.4 is not in the input');
    expect(check('Raise coverage to 80%.')).toBe('number 80 is not in the input');
  });

  it('flags a tier claim other than the computed one, and a tier not in the input', () => {
    expect(check('Checkout is P1 because of churn.')).toBe('tier P1 is not the computed tier P0');
    expect(check('It could even be P3.')).toBe('tier P3 is not in the input');
  });

  it('flags another feature by name or id, any case', () => {
    expect(check('Like admin users, it changes often.')).toBe('names another feature: Admin users');
    expect(check('Unlike Search, it has defects.')).toBe('names another feature: search');
  });
});

describe('groundSummary (decisions A5: summary bullets one by one)', () => {
  const features = [
    { id: 'checkout', name: 'Checkout & payment', tier: 'P0' as const },
    { id: 'admin', name: 'Admin users', tier: 'P1' as const },
  ];
  const facts = 'checkout (checkout): P0, score 18.9\nadmin (admin): P1, score 4.2\n2 features';

  it('keeps grounded bullets and drops each failing one with its reason', () => {
    const r = groundSummary(
      [
        'Checkout & payment is P0 at 18.9 and needs tests first.',
        'Checkout & payment is P1.',
        'Fix 3 flaky tests.',
        'Both features, P0 and P1, need PR-level automation.',
      ],
      facts,
      features,
    );
    expect(r.kept).toEqual([
      'Checkout & payment is P0 at 18.9 and needs tests first.',
      'Both features, P0 and P1, need PR-level automation.',
    ]);
    expect(r.dropped).toEqual([
      { bullet: 'Checkout & payment is P1.', reason: 'tier P1 is not the computed tier P0' },
      { bullet: 'Fix 3 flaky tests.', reason: 'number 3 is not in the input' },
    ]);
  });

  it('checks a tier claim only when the bullet names exactly one feature (by name or id)', () => {
    expect(groundSummary(['admin is P1.'], facts, features).kept).toEqual(['admin is P1.']);
    expect(groundSummary(['admin is P0.'], facts, features).kept).toEqual([]);
    expect(
      groundSummary(['checkout and admin users are P0 and P1.'], facts, features).kept,
    ).toHaveLength(1);
  });
});

describe('ungrounded: k/n ratios and dimension values (Earl, 2026-12-24)', () => {
  const prompt = [
    'Impact ratings (1-5): revenue 5, usersAffected 4, dataIntegrity 5, regulatory 3, reputation 4',
    'Likelihood signals (1-5): churn 4, defectHistory 5, complexity 4, coverageGap 3',
    'Features with coverageGap 1, by tier: P0 0/1, P1 1/1',
  ].join('\n');
  const check = (text: string) => ungrounded(text, prompt, { tier: null, otherNames: [] });

  it('drops "churn 5/5" when churn is 4, and keeps "churn 4"', () => {
    expect(check('Churn is high (churn 5/5).')).toBe('churn 5 is not the input value 4');
    expect(check('Churn is high (churn 4).')).toBeNull();
  });

  it('checks the number right after any dimension name, in any spelling', () => {
    expect(check('Revenue: 5 and users affected 4.')).toBeNull();
    expect(check('Data integrity of 3 matters.')).toBe('dataIntegrity 3 is not the input value 5');
    expect(check('coverageGap=5 here.')).toBe('coverageGap 5 is not the input value 3 or 1');
    // A number not right after the name is not tied to it.
    expect(check('Churn matters for 4 of the 5 ratings.')).toBeNull();
  });

  it('allows a k/n only when the input has that pair', () => {
    expect(check('P1 is covered 1/1, P0 0/1.')).toBeNull();
    expect(check('Only 4/5 of signals are high.')).toBe('ratio 4/5 is not in the input');
  });

  it('skips the dimension check when the input gives no value for it', () => {
    expect(
      ungrounded('churn 4', 'churn is unknown; 4 tests', { tier: null, otherNames: [] }),
    ).toBeNull();
  });
});

describe('ungrounded: "<dimension> N/5" is a rating, not a run count (Earl, 2026-12-24)', () => {
  const prompt = (revenue: number) =>
    `Impact ratings (1-5): revenue ${String(revenue)}, usersAffected 4\nLikelihood signals (1-5): churn 4`;
  const check = (text: string, revenue = 5) =>
    ungrounded(text, prompt(revenue), { tier: null, otherNames: [] });

  it('keeps "revenue 5/5" when revenue is 5, drops it when revenue is 4', () => {
    expect(check('Money flows through it (revenue 5/5).')).toBeNull();
    expect(check('Money flows through it (revenue 5/5).', 4)).toBe(
      'revenue 5 is not the input value 4',
    );
  });

  it('treats "N out of 5" the same way', () => {
    expect(check('Users affected 4 out of 5.')).toBeNull();
    expect(check('Users affected 5 out of 5.')).toBe('usersAffected 5 is not the input value 4');
  });

  it('still drops a bare k/n that is not in the input', () => {
    expect(check('About 5/5 of users are hit.')).toBe('ratio 5/5 is not in the input');
  });

  it('a rating whose dimension has no input value stays under the k/n rule', () => {
    expect(
      ungrounded('churn 4/5', 'no ratings here; 4 and 5', { tier: null, otherNames: [] }),
    ).toBe('ratio 4/5 is not in the input');
  });
});

describe('ungrounded: the tier before the safety floor (risk.rationale v3)', () => {
  const prompt = [
    'Feature: Audit log export (audit-log)',
    'Risk score = impact × likelihood (1-25): 7.05',
    'Tier: P1 (P0 at 16 or more, P1 at 10, P2 at 5, else P3)',
    'Safety floor: the score 7.05 alone gives P2. The tier was raised to P1 because regulatory is rated 5.',
  ].join('\n');
  const check = (text: string, floorFrom?: 'P2') =>
    ungrounded(text, prompt, {
      tier: 'P1',
      otherNames: [],
      ...(floorFrom && { floorFrom }),
    });

  it('keeps the pre-floor tier in a sentence that says why it is not the tier', () => {
    expect(
      check('By score alone it would be P2; the safety floor raised it to P1.', 'P2'),
    ).toBeNull();
    expect(
      check('The score 7.05 is P2 territory, but regulatory 5 raised it to P1.', 'P2'),
    ).toBeNull();
    expect(check('On score alone, 7.05 is P2. The floor applies.', 'P2')).toBeNull();
    expect(check('It is P1. At 7.05 it is P2 territory.', 'P2')).toBe(
      'tier P2 is not the computed tier P1',
    );
  });

  it('drops a plain claim of the pre-floor tier, and any claim without a floor', () => {
    expect(check('Audit log export is P2. It needs tests.', 'P2')).toBe(
      'tier P2 is not the computed tier P1',
    );
    expect(check('By score alone it would be P2; the floor raised it.')).toBe(
      'tier P2 is not the computed tier P1',
    );
  });
});

describe('groundSummary: only P0/P1 can be critical (Earl, 2026-12-25)', () => {
  const features = [
    { id: 'checkout', name: 'Checkout & payment', tier: 'P0' as const },
    { id: 'search', name: 'Product search', tier: 'P3' as const },
  ];
  const facts = 'Checkout & payment (checkout): P0\nProduct search (search): P3';

  it('drops a bullet that calls a P2 or P3 feature critical or urgent', () => {
    const r = groundSummary(
      [
        'Product search has a critical coverage gap.',
        'Search is urgent to automate.',
        'Product search has a coverage gap, but it is not critical.',
        'Checkout & payment is critical: automate it first.',
      ],
      facts,
      features,
    );
    expect(r.dropped).toEqual([
      {
        bullet: 'Product search has a critical coverage gap.',
        reason: 'calls a P3 feature critical',
      },
      { bullet: 'Search is urgent to automate.', reason: 'calls a P3 feature urgent' },
    ]);
    expect(r.kept).toHaveLength(2);
  });
});
