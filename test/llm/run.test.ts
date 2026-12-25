import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import type { LlmProvider } from '../../src/llm/provider.js';
import { NullProvider } from '../../src/llm/null.js';
import { runTask } from '../../src/llm/run.js';
import { FakeProvider } from './fake.js';

const schema = z.object({ category: z.enum(['network', 'unknown']) });
const task = (user: string, system = 'Classify the error.') => ({
  task: 'flaky.categorize',
  promptVersion: 'v1',
  system,
  user,
  schema,
});

describe('runTask', () => {
  it('gives the provider only redacted text, system prompt included', async () => {
    const fake = new FakeProvider({ 'flaky.categorize': { data: { category: 'network' } } });
    const result = await runTask(
      fake,
      task(
        'POST /api/otp?msisdn=09171234567 failed for goku@example.org',
        'Project acme-demo.test',
      ),
      { redactDomains: ['acme-demo.test'] },
    );
    expect(result).toEqual({
      ok: true,
      data: { category: 'network' },
      model: 'fake',
      cached: false,
      ms: 0,
    });
    expect(fake.requests.map((q) => [q.system, q.user])).toEqual([
      ['Project <client-domain>', 'POST /api/otp?<redacted> failed for <email>'],
    ]);
  });

  it('trims the user prompt to maxInputChars after redacting', async () => {
    const fake = new FakeProvider({ 'flaky.categorize': { data: { category: 'unknown' } } });
    await runTask(fake, task(`a@b.co ${'x'.repeat(50)}`), { maxInputChars: 10 });
    expect(fake.requests[0]?.user).toBe('<email> xx\n…[truncated]');
  });

  it('defaults maxInputChars to 12000', async () => {
    const fake = new FakeProvider({ 'flaky.categorize': { data: { category: 'unknown' } } });
    await runTask(fake, task('y'.repeat(12_001)));
    expect(fake.requests[0]?.user).toBe(`${'y'.repeat(12_000)}\n…[truncated]`);
  });

  it('passes a provider failure through', async () => {
    const fake = new FakeProvider({ 'flaky.categorize': { fail: 'timeout' } });
    expect(await runTask(fake, task('e'))).toEqual({ ok: false, reason: 'timeout' });
  });

  it('turns schema-invalid output into invalid-output', async () => {
    const fake = new FakeProvider({ 'flaky.categorize': { data: { category: 'cosmic-rays' } } });
    expect(await runTask(fake, task('e'))).toMatchObject({ ok: false, reason: 'invalid-output' });
  });

  it('never throws: a throwing provider gives reason error', async () => {
    const broken: LlmProvider = {
      name: 'broken',
      model: 'broken',
      health: () => Promise.resolve({ ok: false, models: [] }),
      generate: () => Promise.reject(new Error('boom')),
    };
    expect(await runTask(broken, task('e'))).toEqual({
      ok: false,
      reason: 'error',
      detail: 'boom',
    });
  });
});

describe('NullProvider', () => {
  it('is disabled and sends nothing', async () => {
    const p = new NullProvider();
    expect(await runTask(p, task('e'))).toEqual({ ok: false, reason: 'disabled' });
    expect(await p.health()).toEqual({ ok: false, models: [], detail: 'AI off' });
  });
});
