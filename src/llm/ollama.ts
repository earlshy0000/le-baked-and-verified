// OllamaProvider (04 §4) on /api/chat. Prompts arrive redacted and trimmed (run.ts).
import { z } from 'zod';
import { type Config, isLocalhost, LOCALHOST_MESSAGE } from '../config/schema.js';
import type { FailReason, LlmProvider, LlmRequest, LlmResult } from './provider.js';

export type OllamaConfig = Pick<
  Config['llm'],
  'host' | 'model' | 'temperature' | 'numCtx' | 'timeoutMs' | 'loadTimeoutMs' | 'keepAlive'
>;

type Message = { role: 'system' | 'user' | 'assistant'; content: string };
type Failure = { ok: false; reason: FailReason; detail?: string };
/** A failed answer the model may fix: its content goes back in the repair request. */
type Attempt<T> = LlmResult<T> | (Failure & { answer: string });

// The reply is outside input too (AGENTS.md): only the fields we read.
const ChatReply = z.object({
  message: z.object({ content: z.string() }),
  done_reason: z.string().optional(),
});
const TagsReply = z.object({ models: z.array(z.object({ name: z.string() })) });

const withTag = (name: string) => (name.includes(':') ? name : `${name}:latest`);
const fail = (reason: FailReason, detail: string): Failure => ({ ok: false, reason, detail });

export class OllamaProvider implements LlmProvider {
  readonly name = 'ollama';
  readonly model: string;
  private warm: Promise<Failure | { ok: true; ms: number }> | undefined;

  constructor(
    private readonly cfg: OllamaConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    if (!isLocalhost(cfg.host)) throw new Error(LOCALHOST_MESSAGE);
    this.model = cfg.model;
  }

  private unreachable() {
    return `Ollama not reachable at ${this.cfg.host}: start it with "ollama serve" or open the Ollama app`;
  }

  /** GET /api/version, for doctor. */
  async version(): Promise<{ ok: true; version: string } | Failure> {
    const res = await this.request('/api/version', undefined, 3000, 'no answer within 3000 ms');
    if (!res.ok) return res;
    const body = z.object({ version: z.string() }).safeParse(res.body);
    return body.success
      ? { ok: true, version: body.data.version }
      : fail('error', 'unexpected /api/version reply');
  }

  async health(): Promise<{ ok: boolean; models: string[]; detail?: string }> {
    const res = await this.request('/api/tags', undefined, 3000, 'no answer within 3000 ms');
    if (!res.ok)
      return { ok: false, models: [], ...(res.detail !== undefined && { detail: res.detail }) };
    const body = TagsReply.safeParse(res.body);
    if (!body.success) return { ok: false, models: [], detail: 'unexpected /api/tags reply' };
    const models = body.data.models.map((m) => m.name);
    const { model } = this.cfg;
    return models.map(withTag).includes(withTag(model))
      ? { ok: true, models }
      : { ok: false, models, detail: `model ${model} not pulled: run "ollama pull ${model}"` };
  }

  /**
   * Loads the model once per provider (an empty messages list only loads it), with its own,
   * longer limit: a cold load of a 9B model takes far longer than an answer. A failed load is
   * tried again on the next call.
   */
  warmUp(): Promise<Failure | { ok: true; ms: number }> {
    this.warm ??= (async () => {
      const started = Date.now();
      const res = await this.request(
        '/api/chat',
        {
          model: this.cfg.model,
          messages: [],
          stream: false,
          keep_alive: this.cfg.keepAlive,
          // Ollama reloads a model loaded with another context size (decisions.md "Cold model load").
          options: { num_ctx: this.cfg.numCtx },
        },
        this.cfg.loadTimeoutMs,
        `model load took longer than ${String(this.cfg.loadTimeoutMs)} ms`,
      );
      if (!res.ok) {
        this.warm = undefined;
        return res;
      }
      return { ok: true as const, ms: Date.now() - started };
    })();
    return this.warm;
  }

  async generate<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
    const warm = await this.warmUp();
    if (!warm.ok) return warm;
    const started = Date.now();
    const messages: Message[] = [
      { role: 'system', content: req.system },
      { role: 'user', content: req.user },
    ];
    let result = await this.chat(req, messages);
    // One repair (04 §4): the bad answer and the error go back to the model.
    if (!result.ok && 'answer' in result) {
      result = await this.chat(req, [
        ...messages,
        { role: 'assistant', content: result.answer },
        {
          role: 'user',
          content: `Your previous answer was invalid: ${result.detail ?? ''}. Return only JSON matching the schema.`,
        },
      ]);
    }
    if (result.ok) return { ...result, ms: Date.now() - started };
    const { ok, reason, detail } = result;
    return { ok, reason, ...(detail !== undefined && { detail }) };
  }

  private async chat<T>(req: LlmRequest<T>, messages: Message[]): Promise<Attempt<T>> {
    const res = await this.request(
      '/api/chat',
      {
        model: this.cfg.model,
        messages,
        stream: false,
        think: false, // qwen3.5 otherwise reasons at length: slow and verbose (decisions.md)
        format: z.toJSONSchema(req.schema),
        options: { temperature: this.cfg.temperature, num_ctx: this.cfg.numCtx, seed: 42 },
        keep_alive: this.cfg.keepAlive,
      },
      this.cfg.timeoutMs,
      `no answer within ${String(this.cfg.timeoutMs)} ms`,
    );
    if (!res.ok) return res;
    const reply = ChatReply.safeParse(res.body);
    if (!reply.success) return fail('invalid-output', 'unexpected /api/chat reply');
    // Cut off at num_ctx: a retry would be cut off again.
    if (reply.data.done_reason === 'length')
      return fail('invalid-output', 'answer cut off: raise llm.numCtx');
    const answer = reply.data.message.content;
    let json: unknown;
    try {
      json = JSON.parse(answer);
    } catch {
      return { ...fail('invalid-output', 'not valid JSON'), answer };
    }
    const parsed = req.schema.safeParse(json);
    if (!parsed.success) {
      return { ...fail('invalid-output', z.prettifyError(parsed.error).slice(0, 500)), answer };
    }
    return { ok: true, data: parsed.data, model: this.cfg.model, cached: false, ms: 0 };
  }

  /** One HTTP call; GET without a body. Maps every failure to a reason. */
  private async request(
    path: string,
    body: object | undefined,
    timeoutMs: number,
    timeoutDetail: string,
  ): Promise<{ ok: true; body: unknown } | Failure> {
    let res: Response;
    try {
      res = await this.fetchFn(new URL(path, this.cfg.host), {
        ...(body !== undefined && {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error', // decisions.md "No redirects": the prompt never leaves this machine
      });
    } catch (err) {
      if ((err as Error).name === 'TimeoutError') return fail('timeout', timeoutDetail);
      if (((err as Error).cause as Error | undefined)?.message === 'unexpected redirect') {
        return fail(
          'error',
          `${this.cfg.host} answered with a redirect, which is refused: is this Ollama?`,
        );
      }
      return fail('unreachable', this.unreachable());
    }
    const { model } = this.cfg;
    if (res.status === 404)
      return fail('model-missing', `model ${model} not found: run "ollama pull ${model}"`);
    if (!res.ok)
      return fail('error', `HTTP ${String(res.status)}: ${(await res.text()).slice(0, 500)}`);
    try {
      return { ok: true, body: await res.json() };
    } catch {
      return fail('invalid-output', `Ollama answered ${path} with a body that is not JSON`);
    }
  }
}
