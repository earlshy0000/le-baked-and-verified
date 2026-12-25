import { z } from 'zod';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { type OllamaConfig, OllamaProvider } from '../../src/llm/ollama.js';
import { redact } from '../../src/llm/redact.js';

const CFG: OllamaConfig = {
  host: 'http://127.0.0.1:11434',
  model: 'qwen3.5:9b-q8_0',
  temperature: 0,
  numCtx: 8192,
  timeoutMs: 1000,
  loadTimeoutMs: 2000,
  keepAlive: '10m',
};
const schema = z.object({
  category: z.enum(['network', 'unknown']),
  confidence: z.enum(['low', 'high']),
});
const req = {
  task: 'flaky.categorize',
  promptVersion: 'v1',
  system: redact('Classify.'),
  user: redact('net::ERR_CONNECTION_RESET'),
  schema,
};

type Step = Response | Error | 'hang';
interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

/** A fetch that answers each call with the next step, and records the calls. */
function fakeFetch(steps: Step[]) {
  const calls: Call[] = [];
  const fn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : undefined;
    calls.push({
      url: input instanceof Request ? input.url : input.toString(),
      method: init?.method ?? 'GET',
      body,
    });
    const step = steps.shift();
    if (step === undefined) return Promise.reject(new Error('unexpected fetch'));
    if (step === 'hang') {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error);
        });
      });
    }
    return step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
  };
  return { fn: fn, calls };
}

const loaded = () =>
  Response.json({
    model: CFG.model,
    message: { role: 'assistant', content: '' },
    done: true,
    done_reason: 'load',
  });
const answer = (content: string, done_reason = 'stop') =>
  Response.json({
    model: CFG.model,
    message: { role: 'assistant', content },
    done: true,
    done_reason,
  });
const GOOD = JSON.stringify({ category: 'network', confidence: 'high' });
const refused = () =>
  Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });

describe('OllamaProvider.generate', () => {
  it('warms the model up, then sends the request 04 §4 describes', async () => {
    const f = fakeFetch([loaded(), answer(GOOD)]);
    const result = await new OllamaProvider(CFG, f.fn).generate(req);
    expect(result).toMatchObject({
      ok: true,
      data: { category: 'network', confidence: 'high' },
      model: CFG.model,
      cached: false,
    });
    expect(f.calls).toEqual([
      {
        url: 'http://127.0.0.1:11434/api/chat',
        method: 'POST',
        // num_ctx as in the requests: Ollama reloads a model loaded with another context size.
        body: {
          model: CFG.model,
          messages: [],
          stream: false,
          keep_alive: '10m',
          options: { num_ctx: 8192 },
        },
      },
      {
        url: 'http://127.0.0.1:11434/api/chat',
        method: 'POST',
        body: {
          model: CFG.model,
          messages: [
            { role: 'system', content: 'Classify.' },
            { role: 'user', content: 'net::ERR_CONNECTION_RESET' },
          ],
          stream: false,
          think: false,
          format: z.toJSONSchema(schema),
          options: { temperature: 0, num_ctx: 8192, seed: 42 },
          keep_alive: '10m',
        },
      },
    ]);
  });

  it('warms up once per provider, also for parallel calls', async () => {
    const f = fakeFetch([loaded(), answer(GOOD), answer(GOOD), answer(GOOD)]);
    const p = new OllamaProvider(CFG, f.fn);
    const results = await Promise.all([p.generate(req), p.generate(req), p.generate(req)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(f.calls.filter((c) => (c.body?.messages as unknown[]).length === 0)).toHaveLength(1);
  });

  it('repairs invalid JSON once, sending the bad answer and the error back', async () => {
    const f = fakeFetch([loaded(), answer('not json'), answer(GOOD)]);
    expect(await new OllamaProvider(CFG, f.fn).generate(req)).toMatchObject({ ok: true });
    expect(f.calls[2]?.body?.messages).toEqual([
      { role: 'system', content: 'Classify.' },
      { role: 'user', content: 'net::ERR_CONNECTION_RESET' },
      { role: 'assistant', content: 'not json' },
      {
        role: 'user',
        content:
          'Your previous answer was invalid: not valid JSON. Return only JSON matching the schema.',
      },
    ]);
  });

  it('repairs JSON that does not match the schema', async () => {
    const f = fakeFetch([
      loaded(),
      answer('{"category":"cosmic-rays","confidence":"high"}'),
      answer(GOOD),
    ]);
    expect(await new OllamaProvider(CFG, f.fn).generate(req)).toMatchObject({ ok: true });
    expect(String((f.calls[2]?.body?.messages as { content: string }[])[3]?.content)).toContain(
      'category',
    );
  });

  it('gives invalid-output after one failed repair: two calls, not three', async () => {
    const f = fakeFetch([loaded(), answer('nope'), answer('still nope'), answer(GOOD)]);
    expect(await new OllamaProvider(CFG, f.fn).generate(req)).toEqual({
      ok: false,
      reason: 'invalid-output',
      detail: 'not valid JSON',
    });
    expect(f.calls).toHaveLength(3);
  });

  it('does not repair an answer cut off at num_ctx', async () => {
    const f = fakeFetch([loaded(), answer('{"category":"netw', 'length')]);
    expect(await new OllamaProvider(CFG, f.fn).generate(req)).toEqual({
      ok: false,
      reason: 'invalid-output',
      detail: 'answer cut off: raise llm.numCtx',
    });
    expect(f.calls).toHaveLength(2);
  });

  it('gives invalid-output for a reply body Ollama should not send', async () => {
    const f = fakeFetch([loaded(), Response.json({ unexpected: true })]);
    expect(await new OllamaProvider(CFG, f.fn).generate(req)).toMatchObject({
      ok: false,
      reason: 'invalid-output',
    });
    expect(f.calls).toHaveLength(2);
  });

  it('maps 404 to model-missing with the pull command', async () => {
    const f = fakeFetch([
      Response.json(
        { error: 'model "qwen3.5:9b-q8_0" not found, try pulling it first' },
        { status: 404 },
      ),
    ]);
    expect(await new OllamaProvider(CFG, f.fn).generate(req)).toEqual({
      ok: false,
      reason: 'model-missing',
      detail: 'model qwen3.5:9b-q8_0 not found: run "ollama pull qwen3.5:9b-q8_0"',
    });
  });

  it('maps other HTTP errors to error, body trimmed to 500 characters', async () => {
    const f = fakeFetch([loaded(), new Response('x'.repeat(800), { status: 500 })]);
    expect(await new OllamaProvider(CFG, f.fn).generate(req)).toEqual({
      ok: false,
      reason: 'error',
      detail: `HTTP 500: ${'x'.repeat(500)}`,
    });
  });

  it('maps a refused connection to unreachable', async () => {
    const f = fakeFetch([refused()]);
    expect(await new OllamaProvider(CFG, f.fn).generate(req)).toEqual({
      ok: false,
      reason: 'unreachable',
      detail:
        'Ollama not reachable at http://127.0.0.1:11434: start it with "ollama serve" or open the Ollama app',
    });
  });

  it('maps a slow answer to timeout', async () => {
    const f = fakeFetch([loaded(), 'hang']);
    expect(await new OllamaProvider({ ...CFG, timeoutMs: 20 }, f.fn).generate(req)).toEqual({
      ok: false,
      reason: 'timeout',
      detail: 'no answer within 20 ms',
    });
  });

  it('gives a slow model load its own, longer limit', async () => {
    const f = fakeFetch(['hang']);
    expect(await new OllamaProvider({ ...CFG, loadTimeoutMs: 30 }, f.fn).generate(req)).toEqual({
      ok: false,
      reason: 'timeout',
      detail: 'model load took longer than 30 ms',
    });
  });

  it('tries the warm-up again after it failed', async () => {
    const f = fakeFetch([refused(), loaded(), answer(GOOD)]);
    const p = new OllamaProvider(CFG, f.fn);
    expect(await p.generate(req)).toMatchObject({ ok: false, reason: 'unreachable' });
    expect(await p.generate(req)).toMatchObject({ ok: true });
  });

  it('refuses a host that is not this machine', () => {
    expect(() => new OllamaProvider({ ...CFG, host: 'http://192.168.1.20:11434' })).toThrow(
      /must be on this machine/,
    );
  });
});

describe('OllamaProvider.health', () => {
  const tags = (...names: string[]) => Response.json({ models: names.map((name) => ({ name })) });

  it('is ok when the model is pulled', async () => {
    const f = fakeFetch([tags('llama3.2:3b', 'qwen3.5:9b-q8_0')]);
    expect(await new OllamaProvider(CFG, f.fn).health()).toEqual({
      ok: true,
      models: ['llama3.2:3b', 'qwen3.5:9b-q8_0'],
    });
    expect(f.calls).toEqual([
      { url: 'http://127.0.0.1:11434/api/tags', method: 'GET', body: undefined },
    ]);
  });

  it('names the pull command when the model is missing', async () => {
    const f = fakeFetch([tags('llama3.2:3b')]);
    expect(await new OllamaProvider(CFG, f.fn).health()).toEqual({
      ok: false,
      models: ['llama3.2:3b'],
      detail: 'model qwen3.5:9b-q8_0 not pulled: run "ollama pull qwen3.5:9b-q8_0"',
    });
  });

  it('reads a model without a tag as :latest', async () => {
    const f = fakeFetch([tags('qwen3.5:latest')]);
    expect((await new OllamaProvider({ ...CFG, model: 'qwen3.5' }, f.fn).health()).ok).toBe(true);
  });

  it('says how to start Ollama when it is not reachable', async () => {
    const f = fakeFetch([refused()]);
    expect(await new OllamaProvider(CFG, f.fn).health()).toEqual({
      ok: false,
      models: [],
      detail:
        'Ollama not reachable at http://127.0.0.1:11434: start it with "ollama serve" or open the Ollama app',
    });
  });
});

// decisions.md "No redirects": whatever answers on the Ollama port must not be able to send the
// prompt to another address.
describe('OllamaProvider: redirects', () => {
  it('passes redirect: "error" on every request', async () => {
    const seen: RequestInit['redirect'][] = [];
    const fn = (_input: string | URL | Request, init?: RequestInit) => {
      seen.push(init?.redirect);
      return Promise.resolve(
        seen.length === 1
          ? Response.json({ models: [{ name: CFG.model }] })
          : seen.length === 2
            ? loaded()
            : answer(GOOD),
      );
    };
    const p = new OllamaProvider(CFG, fn);
    await p.health();
    await p.generate(req);
    expect(seen).toEqual(['error', 'error', 'error']);
  });

  it('turns a real 307 into reason error, and the target never gets a request', async () => {
    let targetHits = 0;
    const target = createServer((_q, res) => {
      targetHits++;
      res.end('{}');
    }).listen(0, '127.0.0.1');
    await new Promise((r) => target.once('listening', r));
    const targetPort = (target.address() as AddressInfo).port;
    let redirectorHits = 0;
    const redirector = createServer((_q, res) => {
      redirectorHits++;
      res.writeHead(307, { location: `http://127.0.0.1:${String(targetPort)}/api/chat` });
      res.end();
    }).listen(0, '127.0.0.1');
    await new Promise((r) => redirector.once('listening', r));
    const host = `http://127.0.0.1:${String((redirector.address() as AddressInfo).port)}`;
    try {
      expect(await new OllamaProvider({ ...CFG, host }).generate(req)).toEqual({
        ok: false,
        reason: 'error',
        detail: `${host} answered with a redirect, which is refused: is this Ollama?`,
      });
      expect([redirectorHits, targetHits]).toEqual([1, 0]);
    } finally {
      target.close();
      redirector.close();
    }
  });
});
