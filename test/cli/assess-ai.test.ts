import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { assessAi, renderRationale } from '../../src/cli/assess-ai.js';
import { assessProject } from '../../src/cli/assess.js';
import { FakeProvider, type CannedAnswer } from '../llm/fake.js';

const NOW = new Date('2026-12-21T12:00:00Z');
let tmp: string;
let project: Awaited<ReturnType<typeof assessProject>>;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'assess-ai-'));
  buildDemoRepo(join(tmp, 'repo'), NOW);
  project = await assessProject(join(tmp, 'repo', 'bake-verify.config.yaml'), NOW);
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const GOOD = {
  rationale: 'Checkout scores 18.9 because payment failures hit revenue and data at rating 5.',
  questionsForClient: ['How many orders fail on a bad day?'],
};
const run = (answer: CannedAnswer, provider = new FakeProvider({ 'risk.rationale': answer })) =>
  assessAi(project, { provider, numCtx: 8192 }).then((r) => ({ ...r, provider }));

describe('assessAi (risk.rationale, decisions A2–A5)', () => {
  it('asks once per feature with only the computed facts, and keeps grounded answers', async () => {
    const { ai, provider } = await run({ data: GOOD });
    expect(provider.requests).toHaveLength(4);
    expect(provider.requests[0]?.user).toContain('Feature: Checkout & payment (checkout)');
    expect(provider.requests[0]?.user).toContain('Risk score = impact × likelihood (1-25): 18.90');
    // The same text for every feature: grounded only for checkout (18.9, rating 5 are its facts).
    expect(Object.keys(ai.features)).toEqual(['checkout']);
    expect(ai.features.checkout).toEqual(GOOD);
    expect(ai.dropped.map((d) => d.featureId)).toEqual(['admin', 'login', 'search']);
    expect(ai.dropped[0]?.reason).toMatch(
      /^number 18\.9 is not in the input|names another feature/,
    );
  });

  it('gives every feature without an AI answer the computed sentence (A4), never AI-labelled', async () => {
    const { ai } = await run({ data: GOOD });
    expect(Object.keys(ai.computed)).toEqual(['admin', 'login', 'search']);
    expect(ai.computed.admin).toMatch(/^Why P1: score 4\.2 from impact /);
    const text = renderRationale(project.assessments, ai);
    expect(text).toContain(
      'checkout  AI-assisted note (fake, risk.rationale v3)\n  Checkout scores 18.9',
    );
    expect(text).toContain('  Ask the client: How many orders fail on a bad day?');
    expect(text).toContain(
      'admin  computed (rule-based, no AI answer)\n  Why P1: score 4.2 from impact 2.1 and likelihood 2.0, which alone gives P3; raised to P1 because Data integrity is rated 5.',
    );
    expect(text.match(/AI-assisted/g)).toHaveLength(1);
  });

  it('never changes a number or a tier', async () => {
    const before = JSON.stringify(project.assessments);
    await run({ data: { rationale: 'Checkout is P3 with score 2.0.', questionsForClient: [] } });
    expect(JSON.stringify(project.assessments)).toBe(before);
  });

  it('stops asking once the model is unreachable, and says so once', async () => {
    const { ai, warnings, provider } = await run({ fail: 'unreachable', detail: 'ECONNREFUSED' });
    expect(provider.requests).toHaveLength(1);
    expect(Object.keys(ai.features)).toEqual([]);
    expect(Object.keys(ai.computed)).toEqual(['checkout', 'admin', 'login', 'search']);
    expect(warnings).toEqual([
      'AI unavailable (unreachable: ECONNREFUSED): using rule-based output',
    ]);
  });

  it('counts invalid answers and falls back for those', async () => {
    const { ai, warnings } = await run({ data: { rationale: '' } });
    expect(Object.keys(ai.computed)).toHaveLength(4);
    expect(warnings).toEqual([
      'AI: 4 of 4 answers failed (invalid-output 4); rule-based output for those',
    ]);
  });
});

describe('assess --ai end to end (Ollama stopped)', () => {
  it('prints the same table plus computed sentences, and leaves features.yaml as it was', async () => {
    const { assessAiProject } = await import('../../src/cli/assess-ai.js');
    const config = join(tmp, 'repo', 'bake-verify.config.yaml');
    const features = readFileSync(join(tmp, 'repo', 'features.yaml'));
    const refused = vi.fn(() =>
      Promise.reject(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
      ),
    );
    const result = await assessAiProject(config, { cache: true }, NOW, refused);
    expect(result.project.assessments).toEqual(project.assessments);
    expect(Object.keys(result.ai.computed)).toEqual(['checkout', 'admin', 'login', 'search']);
    expect(result.warnings.at(-1)?.message).toMatch(/^AI unavailable/);
    expect(readFileSync(join(tmp, 'repo', 'features.yaml')).equals(features)).toBe(true);
  });
});
