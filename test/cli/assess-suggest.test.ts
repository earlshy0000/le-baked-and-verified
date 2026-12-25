import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDemoRepo } from '../../scripts/demo-repo.js';
import { assessProject } from '../../src/cli/assess.js';
import {
  assessSuggest,
  assessSuggestProject,
  renderSuggestions,
} from '../../src/cli/assess-suggest.js';
import { FakeProvider, type CannedAnswer } from '../llm/fake.js';

const NOW = new Date('2026-12-21T12:00:00Z');
let tmp: string;
let project: Awaited<ReturnType<typeof assessProject>>;

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'assess-suggest-'));
  buildDemoRepo(join(tmp, 'repo'), NOW);
  project = await assessProject(join(tmp, 'repo', 'bake-verify.config.yaml'), NOW);
});
afterAll(() => {
  rmSync(tmp, { recursive: true, force: true });
});

const GOOD = {
  revenue: 4,
  usersAffected: 5,
  dataIntegrity: 4,
  regulatory: 3,
  reputation: 5,
  reasons: { revenue: 'Every order passes through it.', usersAffected: 'Main journey.' },
  questionsForClient: ['Do refunds also go through checkout?'],
};
const run = (answer: CannedAnswer, redactDomains: string[] = []) => {
  const provider = new FakeProvider({ 'risk.suggest-impact': answer });
  return assessSuggest(project, { provider, numCtx: 8192, redactDomains }).then((r) => ({
    ...r,
    provider,
  }));
};

describe('assessSuggest (risk.suggest-impact, decisions A7, A9, G1)', () => {
  it('asks once per feature with name, id, description and paths, never the ratings', async () => {
    const { provider } = await run({ data: GOOD });
    expect(provider.requests).toHaveLength(4);
    const user = provider.requests[0]?.user ?? '';
    expect(user).toContain('Feature: Checkout & payment (checkout)');
    expect(user).toMatch(/^Paths: \/cart/m);
    expect(user).not.toMatch(/revenue|Impact/);
  });

  it('redacts the description through runTask like every prompt input', async () => {
    const checkout = project.features.features[0];
    if (!checkout) throw new Error('no feature');
    const withDescription = {
      ...project,
      features: {
        features: [
          { ...checkout, description: 'Calls pay.acme.example and mails ops@acme.example.' },
        ],
      },
    };
    const provider = new FakeProvider({ 'risk.suggest-impact': { data: GOOD } });
    await assessSuggest(withDescription, {
      provider,
      numCtx: 8192,
      redactDomains: ['acme.example'],
    });
    const user = provider.requests[0]?.user ?? '';
    expect(user).toMatch(/^Description: Calls /m);
    expect(user).not.toContain('acme.example');
  });

  it('prints current next to suggested, labelled AI for review, and never changes a rating', async () => {
    const before = JSON.stringify(project);
    const { ai } = await run({ data: GOOD });
    expect(JSON.stringify(project)).toBe(before);
    const text = renderSuggestions(project, ai);
    expect(text).toContain(
      'Suggested impact ratings (AI-suggested for review: fake, risk.suggest-impact v1; features.yaml is not changed)',
    );
    expect(text).toContain('checkout\n  revenue 5 -> 4: Every order passes through it.');
    expect(text).toContain('  usersAffected 5 (same): Main journey.');
    expect(text).toContain('  regulatory 3 (same)\n');
    expect(text).toContain('  Ask the client: Do refunds also go through checkout?');
  });

  it('says so for a feature without a valid answer, and counts the failures', async () => {
    const { ai, warnings } = await run({ data: { ...GOOD, revenue: 9 } });
    expect(Object.keys(ai.features)).toEqual([]);
    expect(renderSuggestions(project, ai)).toContain(
      'checkout\n  no suggestion (no valid AI answer)',
    );
    expect(warnings).toEqual([
      'AI: 4 of 4 answers failed (invalid-output 4); rule-based output for those',
    ]);
  });
});

describe('assess --ai --suggest end to end (mocked Ollama)', () => {
  it('prints suggestions and never writes features.yaml or any project file, only the answer cache (G1)', async () => {
    const repo = join(tmp, 'repo');
    const config = join(repo, 'bake-verify.ai.yaml');
    const yaml = readFileSync(join(repo, 'bake-verify.config.yaml'), 'utf8');
    writeFileSync(config, yaml.replace(/enabled: false/, 'enabled: true'));
    const features = readFileSync(join(repo, 'features.yaml'));
    const files = readdirSync(repo).sort();
    const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/api/tags')) {
        return Promise.resolve(Response.json({ models: [{ name: project.config.llm.model }] }));
      }
      const body = JSON.parse(init?.body as string) as { messages: unknown[] };
      const content = body.messages.length === 0 ? '' : JSON.stringify(GOOD);
      return Promise.resolve(
        Response.json({ message: { role: 'assistant', content }, done: true, done_reason: 'stop' }),
      );
    }) as typeof fetch;
    const r = await assessSuggestProject(config, { cache: false }, NOW, fetchFn);
    expect(r.warnings.map((w) => w.message)).not.toContainEqual(
      expect.stringMatching(/^AI/) as unknown,
    );
    expect(Object.keys(r.ai.features).sort()).toEqual(['admin', 'checkout', 'login', 'search']);
    expect(r.project.assessments).toEqual(project.assessments);
    expect(readFileSync(join(repo, 'features.yaml')).equals(features)).toBe(true);
    // The only new entry is the answer cache (04 §7.4), which every --ai command uses.
    expect(readdirSync(repo).filter((f) => !files.includes(f))).toEqual(['.bake-verify']);
    expect(readdirSync(join(repo, '.bake-verify'))).toEqual(['demo-shop.sqlite']);
  });
});
