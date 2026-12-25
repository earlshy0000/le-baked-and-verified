import { describe, expect, it } from 'vitest';
import { CATEGORY_DEFINITIONS } from '../../../src/core/flaky/categorize.js';
import * as categorize from '../../../src/llm/tasks/flaky-categorize.js';
import * as rootCause from '../../../src/llm/tasks/flaky-root-cause.js';
import * as rationale from '../../../src/llm/tasks/risk-rationale.js';
import * as summary from '../../../src/llm/tasks/report-summary.js';
import * as suggest from '../../../src/llm/tasks/risk-suggest-impact.js';
import { buildAuditModel } from '../../../src/core/report/model.js';
import { assessment, input } from '../../core/report/fixtures.js';
import { trimStack } from '../../../src/llm/tasks/stack.js';

const stack = [
  'Error: boom',
  '    at Object.click (/work/node_modules/playwright-core/lib/client/locator.js:1:1)',
  ...Array.from(
    { length: 20 },
    (_, i) => `    at tests/checkout/payment.spec.ts:${String(i + 1)}:5`,
  ),
].join('\n');

describe('trimStack', () => {
  it('drops node_modules frames and keeps 15 lines', () => {
    const out = trimStack(stack);
    const lines = out.split('\n');
    expect(lines).toHaveLength(15);
    expect(out).not.toContain('node_modules');
    expect(lines[0]).toBe('Error: boom');
    expect(trimStack(null)).toBe('');
  });
});

describe('flaky.categorize prompt (decisions.md "Category definitions")', () => {
  it('quotes every category definition in the system prompt', () => {
    const system = categorize.system();
    for (const [name, def] of Object.entries(CATEGORY_DEFINITIONS)) {
      expect(system).toContain(`- ${name}: ${def}`);
    }
    expect(system).toContain('any net::ERR_ error');
    expect(system).toMatch(/Return JSON with: category, confidence/);
  });

  it('gives the message and the trimmed stack', () => {
    expect(categorize.buildUser({ message: 'Error: something odd', stack })).toBe(
      `Error message:\nError: something odd\n\nStack (top):\n${trimStack(stack)}`,
    );
    expect(categorize.buildUser({ message: 'Error: x', stack: null })).toBe(
      'Error message:\nError: x',
    );
  });

  it('accepts only known categories', () => {
    expect(categorize.schema.safeParse({ category: 'network', confidence: 'high' }).success).toBe(
      true,
    );
    expect(categorize.schema.safeParse({ category: 'cosmic', confidence: 'high' }).success).toBe(
      false,
    );
  });
});

describe('flaky.root-cause prompt (04 §5.1)', () => {
  const input = {
    testTitle: 'checkout › pays by card',
    file: 'tests/checkout/payment.spec.ts',
    flakeRate: 0.05,
    flakyRuns: 3,
    runs: 60,
    category: 'locator',
    tier: 'P0' as const,
    p50Ms: 2950,
    p95Ms: 3000,
    errors: [
      { message: 'Error: strict mode violation', stack },
      { message: 'Error: two', stack: null },
      { message: 'Error: three', stack: null },
      { message: 'Error: four', stack: null },
    ],
    sourceExcerpt: "test('pays by card', async () => {});",
  };

  it('puts the computed values, then up to 3 errors, then the source last', () => {
    const user = rootCause.buildUser(input);
    expect(user.split('\n').slice(0, 4)).toEqual([
      'Test: checkout › pays by card (tests/checkout/payment.spec.ts)',
      'Tier: P0',
      'Flake rate: 5.0% (3 of 60 runs), rule-based category: locator',
      'Duration p50=2950ms p95=3000ms',
    ]);
    expect(user).toContain('--- error 3 ---\nError: three');
    expect(user).not.toContain('four');
    expect(user).not.toContain('node_modules');
    expect(user.indexOf('Test source (excerpt):')).toBeGreaterThan(user.indexOf('--- error 3 ---'));
    expect(user.endsWith("```ts\ntest('pays by card', async () => {});\n```")).toBe(true);
  });

  it('says so when the source or durations are unknown', () => {
    const user = rootCause.buildUser({
      ...input,
      sourceExcerpt: null,
      p50Ms: null,
      p95Ms: null,
      tier: null,
    });
    expect(user).toContain('Tier: none');
    expect(user).toContain('Duration: unknown');
    expect(user).toContain('Test source: not found');
  });

  it('defines every likely cause, one line each (v2)', () => {
    expect(rootCause.version).toBe('v2');
    expect(Object.keys(rootCause.LIKELY_CAUSE_DEFINITIONS)).toEqual(
      rootCause.schema.shape.likelyCause.options,
    );
    for (const [name, def] of Object.entries(rootCause.LIKELY_CAUSE_DEFINITIONS)) {
      expect(rootCause.system).toContain(`- ${name}: ${def}`);
    }
    expect(rootCause.LIKELY_CAUSE_DEFINITIONS['unstable-locator']).toContain(
      'strict mode violation',
    );
    expect(rootCause.LIKELY_CAUSE_DEFINITIONS['network-dependency']).toContain(
      'any net::ERR_ error',
    );
    expect(rootCause.LIKELY_CAUSE_DEFINITIONS['network-dependency']).toContain('5xx');
  });

  it('system prompt (snapshot)', () => {
    expect(rootCause.system).toMatchInlineSnapshot(`
      "You are a senior Playwright test engineer diagnosing flaky end-to-end tests.
      Likely causes (pick the one whose definition matches the evidence):
      - race-condition: the test acts or asserts before an async step it depends on has finished (a request, a render, a state update), so the result depends on which finishes first.
      - unstable-locator: the locator does not identify one ready element: strict mode violation (resolved to multiple elements), element not attached, not visible, or another element intercepts pointer events.
      - test-data-collision: tests share or reuse data: the record already exists, a duplicate key, HTTP 409, or another test changes data this test reads.
      - environment: the machine, browser or CI setup failed: browserType.launch errors, the page, context or browser was closed, out of memory, a missing dependency.
      - network-dependency: a call to the backend or a third party failed: any net::ERR_ error, a 5xx response (even inside expect()), ECONNRESET, ECONNREFUSED or socket hang up.
      - animation-or-timing: the test depends on time instead of state: fixed waits, animations or transitions still running, or a timeout too short for a slow but correct step.
      - order-dependency: the result depends on which tests ran before or alongside it (state, storage or cookies left behind).
      - app-bug: the application itself sometimes behaves wrongly, and the test reports it correctly.
      - unknown: the evidence does not point to one cause.
      Rules:
      - Use ONLY the evidence given. If it is not enough, answer likelyCause "unknown" with confidence "low".
      - "evidence" must quote short fragments copied from the input.
      - Only mention numbers and tiers that appear in the input; never restate them differently.
      - Prefer fixes that follow Playwright best practice: web-first assertions, getByRole/getByTestId locators,
        waiting on state not time, isolated test data, no fixed sleeps.
      - Return JSON with: likelyCause, explanation, suggestedFix, evidence, confidence."
    `);
  });

  it('asks for evidence quoted from the input', () => {
    expect(rootCause.system).toContain(
      '"evidence" must quote short fragments copied from the input',
    );
    expect(rootCause.system).toContain(
      'Return JSON with: likelyCause, explanation, suggestedFix, evidence, confidence.',
    );
  });
});

describe('risk.rationale prompt (04 §5.4, decisions A2)', () => {
  const facts: rationale.RationaleFacts = {
    id: 'checkout',
    name: 'Checkout & payment',
    impact: { revenue: 5, usersAffected: 4, dataIntegrity: 5, regulatory: 3, reputation: 4 },
    impactScore: 4.5,
    signals: { churn: 4, defectHistory: 5, complexity: 4, coverageGap: 3 },
    likelihood: 4.2,
    score: 18.9,
    tier: 'P0',
    thresholds: { p0: 16, p1: 10, p2: 5 },
    override: null,
    coverage: 'some paths have no tests',
    cadence: 'every PR, blocking',
  };

  it('gives only the computed facts, the scales and the thresholds', () => {
    expect(rationale.buildUser(facts)).toBe(
      [
        'Feature: Checkout & payment (checkout)',
        'Impact ratings (1-5): Revenue 5, Users affected 4, Data integrity 5, Regulatory 3, Reputation 4',
        'Impact score (weighted, 1-5): 4.50',
        'Likelihood signals (1-5): Code churn 4, Defect history 5, Complexity 4, Test coverage gap 3',
        'Likelihood score (weighted, 1-5): 4.20',
        'Risk score = impact × likelihood (1-25): 18.90',
        'Tier: P0 (P0 at 16 or more, P1 at 10, P2 at 5, else P3)',
        'Safety floor: not applied',
        'Coverage: some paths have no tests',
        'Cadence: every PR, blocking',
      ].join('\n'),
    );
  });

  it('says in plain words when the safety floor raised the tier and the score did not change', () => {
    const admin: rationale.RationaleFacts = {
      ...facts,
      id: 'admin',
      name: 'Admin user management',
      impact: { revenue: 2, usersAffected: 1, dataIntegrity: 5, regulatory: 3, reputation: 1 },
      score: 4.08,
      tier: 'P1',
      override: { from: 'P3', dimensions: ['dataIntegrity'], floor: 5 },
    };
    const lines = rationale.buildUser(admin).split('\n');
    expect(lines).toContain('Risk score = impact × likelihood (1-25): 4.08');
    expect(lines).toContain('Tier: P1 (P0 at 16 or more, P1 at 10, P2 at 5, else P3)');
    expect(lines).toContain(
      'Safety floor: the score 4.08 alone gives P3. The tier was raised to P1 because Data integrity is rated 5 (Revenue, Data integrity or Regulatory rated 5 or more means at least P1). The score did not change.',
    );
    expect(lines.some((l) => l.startsWith('Override'))).toBe(false);
    expect(rationale.version).toBe('v3');
    expect(rationale.system).toMatch(
      /Write rating names as given \(Data integrity\), never in camelCase\./,
    );
    expect(rationale.system).toMatch(
      /If the safety floor raised the tier, say so: the tier comes from that rule, not from the score\. Do not call the score high\./,
    );
  });

  it('tells the model not to change or invent numbers, and asks for JSON', () => {
    expect(rationale.system).toMatch(/Never change the tier or a score/);
    expect(rationale.system).toMatch(/Use only numbers that appear in the facts/);
    expect(rationale.system).toMatch(/Return JSON with: rationale, questionsForClient/);
  });

  it('limits the answer as 04 §5.4 (A2) says', () => {
    const ok = { rationale: 'x'.repeat(400), questionsForClient: ['a', 'b', 'c'] };
    expect(rationale.schema.safeParse(ok).success).toBe(true);
    expect(rationale.schema.safeParse({ ...ok, rationale: 'x'.repeat(401) }).success).toBe(false);
    expect(
      rationale.schema.safeParse({ ...ok, questionsForClient: ['a', 'b', 'c', 'd'] }).success,
    ).toBe(false);
  });
});

describe('report.summary prompt (04 §5.4, decisions A5, A6)', () => {
  const model = buildAuditModel(
    input([
      assessment('checkout', 'P0', 18.94, 5),
      assessment('admin', 'P1', 4.2, 1, {
        overrides: [
          { rule: 'floorP1IfImpact', dimensions: ['dataIntegrity'], from: 'P3', to: 'P1' },
        ],
      }),
      assessment('wishlist', 'P3', 2, 1),
    ]),
  );

  it('gives the audit view-model only: features, coverage, gaps, plan and the computed bullets', () => {
    const user = summary.buildUser(summary.summaryFacts(model));
    expect(user).toBe(
      [
        'Features (highest risk first):',
        '- Name of checkout (checkout): P0, score 18.9, impact 2.0, likelihood 9.5, override none',
        '- Name of admin (admin): P1, score 4.2, impact 2.0, likelihood 2.1, override Raised from P3: Data integrity is rated 5.',
        '- Name of wishlist (wishlist): P3, score 2.0, impact 2.0, likelihood 1.0, override none',
        'Fully tested (every path has tests), by tier: P0 0 of 1, P1 1 of 1, P3 1 of 1',
        'P0/P1 coverage gaps: checkout (P0, no matching tests)',
        'P0 automation order: checkout',
        'Computed summary:',
        ...model.summary.map((b) => `- ${b}`),
      ].join('\n'),
    );
    expect(user).not.toContain('demo-shop');
  });

  it('tells the model not to change or invent numbers, and asks for JSON', () => {
    expect(summary.version).toBe('v3');
    expect(summary.system).toMatch(
      /Only the P0\/P1 coverage gaps listed are critical; never call a P2 or P3 feature critical or urgent\./,
    );
    expect(summary.system).toMatch(/never change a tier or a score/);
    expect(summary.system).toMatch(/use only numbers that appear in the facts/);
    expect(summary.system).toMatch(/Return JSON with: bullets/);
  });

  it('limits the answer as 04 §5.4 says: 1 to 5 bullets of at most 220 characters', () => {
    const ok = { bullets: ['a', 'b', 'c', 'd', 'x'.repeat(220)] };
    expect(summary.schema.safeParse(ok).success).toBe(true);
    expect(summary.schema.safeParse({ bullets: [] }).success).toBe(false);
    expect(summary.schema.safeParse({ bullets: [...ok.bullets, 'f'] }).success).toBe(false);
    expect(summary.schema.safeParse({ bullets: ['x'.repeat(221)] }).success).toBe(false);
    expect(summary.schema.safeParse({ bullets: [''] }).success).toBe(false);
  });
});

describe('risk.suggest-impact prompt (04 §5.3, decisions A7, G1)', () => {
  const facts: suggest.SuggestFacts = {
    id: 'checkout',
    name: 'Checkout & payment',
    description: 'Card and wallet payment for orders.',
    paths: ['/cart', '/checkout'],
  };

  it('gives name, id, description and paths, and never the current ratings', () => {
    expect(suggest.buildUser(facts)).toBe(
      [
        'Feature: Checkout & payment (checkout)',
        'Description: Card and wallet payment for orders.',
        'Paths: /cart, /checkout',
      ].join('\n'),
    );
    expect(suggest.buildUser({ ...facts, description: null, paths: [] })).toBe(
      'Feature: Checkout & payment (checkout)\nDescription: none\nPaths: none',
    );
  });

  it('gives the 03 §1.1 scale for every dimension and asks for JSON', () => {
    for (const d of ['revenue', 'usersAffected', 'dataIntegrity', 'regulatory', 'reputation']) {
      expect(suggest.system).toContain(`${d}: 1 =`);
    }
    expect(suggest.system).toMatch(/Direct money flow/);
    expect(suggest.system).toMatch(
      /Return JSON with: revenue, usersAffected, dataIntegrity, regulatory, reputation, reasons, questionsForClient/,
    );
  });

  it('takes integer ratings 1-5, reasons by dimension and up to 5 questions', () => {
    const ok = {
      revenue: 5,
      usersAffected: 4,
      dataIntegrity: 4,
      regulatory: 3,
      reputation: 5,
      reasons: { revenue: 'Takes payments.' },
      questionsForClient: ['a', 'b', 'c', 'd', 'e'],
    };
    expect(suggest.schema.safeParse(ok).success).toBe(true);
    expect(suggest.schema.safeParse({ ...ok, revenue: 6 }).success).toBe(false);
    expect(suggest.schema.safeParse({ ...ok, revenue: 4.5 }).success).toBe(false);
    expect(suggest.schema.safeParse({ ...ok, reasons: { speed: 'x' } }).success).toBe(false);
    expect(suggest.schema.safeParse({ ...ok, reasons: { revenue: 'x'.repeat(201) } }).success).toBe(
      false,
    );
    expect(
      suggest.schema.safeParse({ ...ok, questionsForClient: [...ok.questionsForClient, 'f'] })
        .success,
    ).toBe(false);
  });
});
