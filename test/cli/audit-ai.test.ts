import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { renderAuditMarkdown } from '../../src/adapters/report-markdown.js';
import { assessProject } from '../../src/cli/assess.js';
import { auditAi, auditAiProject } from '../../src/cli/audit-ai.js';
import { auditInput } from '../../src/cli/report.js';
import { buildAuditModel } from '../../src/core/report/model.js';
import { FakeProvider, type CannedAnswer } from '../llm/fake.js';

const NOW = new Date('2026-12-21T12:00:00Z');
let tmp: string;
let project: Awaited<ReturnType<typeof assessProject>>;
let model: ReturnType<typeof buildAuditModel>;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'audit-ai-'));
  buildDemoRepo(join(tmp, 'repo'), NOW);
  project = await assessProject(join(tmp, 'repo', 'bake-verify.config.yaml'), NOW);
  model = buildAuditModel(auditInput(project, NOW));
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const RATIONALE = {
  rationale: 'Checkout scores 18.9 because payment failures hit revenue at rating 5.',
  questionsForClient: ['How many orders fail on a bad day?'],
};
const BULLETS = [
  'Checkout & payment is the top risk at 18.9 and is P0.',
  'Checkout & payment is P2.',
  'Automate checkout first: 3 of its paths have no tests.',
];
const run = (answers: Record<string, CannedAnswer>) => {
  const provider = new FakeProvider(answers);
  return auditAi(project, model, { provider, numCtx: 8192 }).then((r) => ({ ...r, provider }));
};

describe('auditAi (report audit --ai, decisions A3–A8, G2)', () => {
  it('asks the rationale for P0/P1 features only, then one summary from the view-model', async () => {
    const { provider } = await run({
      'risk.rationale': { data: RATIONALE },
      'report.summary': { data: { bullets: BULLETS } },
    });
    expect(provider.requests.map((r) => r.task)).toEqual([
      'risk.rationale',
      'risk.rationale',
      'report.summary',
    ]);
    expect(provider.requests[1]?.user).toContain('Feature: Admin user management (admin)');
    const summaryPrompt = provider.requests[2]?.user ?? '';
    expect(summaryPrompt).toContain('- Checkout & payment (checkout): P0, score 18.9');
    expect(summaryPrompt).not.toContain(project.config.project.name);
  });

  it('keeps grounded bullets, drops the rest with reasons, and marks only AI text as AI', async () => {
    const { ai } = await run({
      'risk.rationale': { data: RATIONALE },
      'report.summary': { data: { bullets: BULLETS } },
    });
    expect(ai.text.summary).toEqual([BULLETS[0]]);
    expect(ai.dropped).toEqual([
      {
        featureId: 'admin',
        reason: expect.stringMatching(/not in the input|another feature/) as unknown,
      },
      { bullet: BULLETS[1], reason: 'tier P2 is not the computed tier P0' },
      { bullet: BULLETS[2], reason: 'number 3 is not in the input' },
    ]);
    expect(ai.text.rationale.map((r) => [r.featureId, r.source])).toEqual([
      ['checkout', 'ai'],
      ['admin', 'computed'],
    ]);
    expect(ai.text.rationale[1]?.text).toMatch(/^Why P1: score 4\.2 from impact /);
    expect(ai.text.used.map((u) => `${u.task} ${u.model} ${u.version}`)).toEqual([
      'report.summary fake v3',
      'risk.rationale fake v3',
    ]);
  });

  it('never changes the computed model: numbers, tiers and computed bullets stay', async () => {
    const before = JSON.stringify(model);
    const { ai } = await run({
      'risk.rationale': { data: { rationale: 'Checkout is P3.', questionsForClient: [] } },
      'report.summary': { data: { bullets: ['Everything is P3.'] } },
    });
    expect(JSON.stringify(model)).toBe(before);
    const md = renderAuditMarkdown({ ...model, ai: ai.text });
    for (const b of model.summary) expect(md).toContain(`- ${b}`);
  });

  it('stops after one request when the model is unreachable: no summary, all computed', async () => {
    const { ai, warnings, provider } = await run({
      'risk.rationale': { fail: 'unreachable', detail: 'ECONNREFUSED' },
      'report.summary': { data: { bullets: BULLETS } },
    });
    expect(provider.requests).toHaveLength(1);
    expect(ai.text.summary).toEqual([]);
    expect(ai.text.rationale.every((r) => r.source === 'computed')).toBe(true);
    expect(ai.text.used).toEqual([]);
    expect(warnings).toEqual([
      'AI unavailable (unreachable: ECONNREFUSED): using rule-based output',
    ]);
  });

  it('counts an invalid summary and shows no box', async () => {
    const { ai, warnings } = await run({
      'risk.rationale': { data: RATIONALE },
      'report.summary': { data: { bullets: [] } },
    });
    expect(ai.text.summary).toEqual([]);
    expect(warnings).toContain(
      'AI: 1 of 1 answers failed (invalid-output 1); rule-based output for those',
    );
    expect(renderAuditMarkdown({ ...model, ai: ai.text }).match(/AI-assisted note/g)).toHaveLength(
      1,
    );
  });
});

describe('report audit --ai end to end (Ollama stopped)', () => {
  it('asks nothing, writes the computed report plus computed rationale, features.yaml unchanged', async () => {
    const features = readFileSync(join(tmp, 'repo', 'features.yaml'));
    const refused = vi.fn(() =>
      Promise.reject(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
      ),
    );
    const config = join(tmp, 'repo', 'bake-verify.config.yaml');
    const r = await auditAiProject(config, { cache: true }, NOW, refused);
    const { ai, ...computed } = r.model;
    expect(computed).toEqual(model);
    expect(ai.summary).toEqual([]);
    expect(ai.rationale.map((x) => [x.featureId, x.source])).toEqual([
      ['checkout', 'computed'],
      ['admin', 'computed'],
    ]);
    expect(r.warnings.at(-1)?.message).toMatch(/^AI unavailable/);
    expect(readFileSync(join(tmp, 'repo', 'features.yaml')).equals(features)).toBe(true);
  });
});
