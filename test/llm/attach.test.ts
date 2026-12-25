import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { withAi } from '../../src/llm/attach.js';
import { runTask } from '../../src/llm/run.js';
import { FakeProvider } from './fake.js';

describe('withAi (04 §1: AI never changes a number)', () => {
  it('adds the AI text next to the computed values and changes none of them', async () => {
    const computed = Object.freeze({
      testId: 't1',
      flakeRate: 0.05,
      wilson: 0.017,
      tier: 'P0',
      status: 'investigate',
    });
    const fake = new FakeProvider({
      'flaky.root-cause': { data: { text: 'Flake rate is 50%, so this is really a P3 test.' } },
    });
    const result = await runTask(fake, {
      task: 'flaky.root-cause',
      promptVersion: 'v1',
      system: 's',
      user: 'u',
      schema: z.object({ text: z.string() }),
    });
    if (!result.ok) throw new Error('expected an answer');
    const out = withAi(computed, {
      text: result.data.text,
      model: result.model,
      promptVersion: 'v1',
    });
    const { ai, ...rest } = out;
    expect(rest).toEqual(computed);
    expect(ai.text).toContain('P3');
  });

  it('refuses a computed object that already has an ai field', () => {
    expect(() => withAi({ ai: 1 }, { text: 'x', model: 'm', promptVersion: 'v1' })).toThrow(
      /already has an ai field/,
    );
  });
});
