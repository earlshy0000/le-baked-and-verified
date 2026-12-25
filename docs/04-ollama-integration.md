# 04 — Ollama Integration

## 1. What the AI does (and doesn't do)

The LLM is an **assistant to the consultant**, never the decision-maker. Scores, tiers, flake rates and test selection stay deterministic (see 03). AI tasks:

| Task id | Command | Input | Output (structured) | Without AI |
|---|---|---|---|---|
| `risk.rationale` | `assess --ai` | Feature def + computed score/tier | 2–3 sentence rationale + questions to ask the client | Template sentence from the numbers |
| `risk.suggest-impact` | `assess --ai --suggest` | Feature name, paths, short description | Suggested 1–5 ratings with reasons, **marked as suggestions** | Consultant rates manually |
| `flaky.categorize` | `flaky --ai` | Error message + top of stack (redacted) for `unknown` category | Category + confidence | Stays `unknown` |
| `flaky.root-cause` | `flaky --ai` | Test source excerpt + last 3 errors + durations | Likely cause + suggested fix + confidence | Category fix hint from rules |
| `report.summary` | `report --ai` | Report view-model (numbers only) | Executive summary bullets | Template bullets |

**Rule:** AI never changes a number. If the model's text contradicts a computed value, the text is discarded (see §7.3).

**Why local Ollama fits here:** these tasks are short, structured summarizing and classifying. Mid-size local models handle that well, and client code never leaves your machine, which you can promise in proposals. Heavy agentic work (generating whole suites) is a different problem; keep the provider interface so a cloud model can be plugged in later if a client opts in.

---

## 2. Local setup

```bash
# macOS
brew install ollama            # or download the app from ollama.com
ollama serve                   # the desktop app runs this automatically

# pull models (check exact tags on ollama.com/library, since tags change)
ollama pull qwen3.5:9b-q8_0    # our model (decisions.md "Model"); needs think:false, see §4

# smoke test
curl http://127.0.0.1:11434/api/version
curl http://127.0.0.1:11434/api/tags
```

### Model sizing by machine memory (starting point; benchmark with §9)

| Unified memory / RAM | Primary model size | Notes |
|---|---|---|
| 8 GB | 3–4B | Categorization fine, root-cause hints weaker |
| 16 GB | 7–8B | Recommended minimum for this project |
| 32 GB+ | 14B | Better root-cause and summaries; slower |

Useful environment variables (set them on the Ollama server, not in the app):

| Variable | Use |
|---|---|
| `OLLAMA_HOST` | Bind address/port (default `127.0.0.1:11434`). Keep it on localhost |
| `OLLAMA_KEEP_ALIVE` | How long models stay loaded (also settable per request) |
| `OLLAMA_NUM_PARALLEL` | Parallel requests per model; keep 1–2 on a laptop |
| `OLLAMA_MAX_LOADED_MODELS` | Avoid loading two models at once on small machines (if `llm.fallbackModel` is set) |

**Security:** never expose Ollama on `0.0.0.0` or the internet. It has no authentication.

---

## 3. Provider abstraction

```ts
// src/llm/provider.ts
import type { ZodType } from 'zod';

export interface LlmRequest<T> {
  task: string;                 // e.g. 'flaky.root-cause'
  promptVersion: string;        // e.g. 'v3', which goes into the cache key
  system: string;
  user: string;
  schema: ZodType<T>;
  maxInputChars?: number;
}

export type LlmResult<T> =
  | { ok: true; data: T; model: string; cached: boolean; ms: number }
  | { ok: false; reason: 'disabled' | 'unreachable' | 'model-missing' | 'timeout' | 'invalid-output' | 'error'; detail?: string };

export interface LlmProvider {
  readonly name: string;
  health(): Promise<{ ok: boolean; models: string[]; detail?: string }>;
  generate<T>(req: LlmRequest<T>): Promise<LlmResult<T>>;
}
```

- `OllamaProvider`: the real one.
- `NullProvider`: always returns `{ ok: false, reason: 'disabled' }`. Used with `--no-ai`, in CI, and in unit tests of callers.
- `FakeProvider` (test only): returns canned outputs per task for deterministic tests.
- Later, if needed: `AnthropicProvider` / `OpenAIProvider` with the same interface, opt-in per client.

**Callers never throw on AI failure.** Every task has a deterministic fallback (table in §1), and the CLI prints one warning line per run, e.g. `AI unavailable (unreachable): using rule-based output`.

---

## 4. OllamaProvider implementation

Use Ollama's REST API directly with `fetch`. It's small, and you get full control over timeouts. (The official `ollama` npm package works too; the request shape is the same.)

```ts
// src/llm/ollama.ts
import { z } from 'zod';                                 // zod v4: z.toJSONSchema(), no zod-to-json-schema
import type { LlmProvider, LlmRequest, LlmResult } from './provider';
import { redact } from './redact';
import { LlmCache, cacheKey } from './cache';

export interface OllamaConfig {
  host: string;            // http://127.0.0.1:11434
  model: string;
  fallbackModel?: string;
  temperature: number;     // 0 for reproducibility
  numCtx: number;          // context window, e.g. 8192
  timeoutMs: number;
  keepAlive: string;       // '10m'
}

export class OllamaProvider implements LlmProvider {
  readonly name = 'ollama';
  constructor(private cfg: OllamaConfig, private cache?: LlmCache) {}

  async health() {
    try {
      const res = await fetch(`${this.cfg.host}/api/tags`, { signal: AbortSignal.timeout(3000) });
      if (!res.ok) return { ok: false, models: [], detail: `HTTP ${res.status}` };
      const body = (await res.json()) as { models: { name: string }[] };
      const models = body.models.map((m) => m.name);
      const ok = models.includes(this.cfg.model);
      return { ok, models, detail: ok ? undefined : `model ${this.cfg.model} not pulled: run "ollama pull ${this.cfg.model}"` };
    } catch (e) {
      return { ok: false, models: [], detail: `Ollama not reachable at ${this.cfg.host}` };
    }
  }

  async generate<T>(req: LlmRequest<T>): Promise<LlmResult<T>> {
    const user = this.prepare(req.user, req.maxInputChars);
    const key = cacheKey(req.task, req.promptVersion, this.cfg.model, req.system, user);
    const hit = this.cache?.get<T>(key);
    if (hit) return { ok: true, data: hit, model: this.cfg.model, cached: true, ms: 0 };

    const first = await this.call(this.cfg.model, req, user);
    if (first.ok) { this.cache?.set(key, req.task, this.cfg.model, req.promptVersion, first.data); return first; }

    // one repair attempt for invalid JSON/schema, feeding the error back
    if (first.reason === 'invalid-output') {
      const repaired = await this.call(this.cfg.model, req, user, first.detail);
      if (repaired.ok) { this.cache?.set(key, req.task, this.cfg.model, req.promptVersion, repaired.data); return repaired; }
    }

    // fallback model for timeouts / missing model
    if (this.cfg.fallbackModel && this.cfg.fallbackModel !== this.cfg.model
        && (first.reason === 'timeout' || first.reason === 'model-missing')) {
      return this.call(this.cfg.fallbackModel, req, user);   // not cached: cache key is tied to the primary model
    }
    return first;
  }

  private prepare(text: string, maxChars = 12_000): string {
    const clean = this.cfg.redact ? redact(text) : text;
    return clean.length > maxChars ? clean.slice(0, maxChars) + '\n…[truncated]' : clean;
  }

  private async call<T>(model: string, req: LlmRequest<T>, user: string, repairHint?: string): Promise<LlmResult<T>> {
    const started = Date.now();
    const messages = [
      { role: 'system', content: req.system },
      { role: 'user', content: user },
      ...(repairHint ? [{ role: 'user', content: `Your previous answer was invalid: ${repairHint}. Return only JSON matching the schema.` }] : []),
    ];
    try {
      const res = await fetch(`${this.cfg.host}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
        body: JSON.stringify({
          model,
          messages,
          stream: false,
          think: false,                                 // qwen3.5 reasons at length otherwise: slow and verbose (decisions.md)
          format: z.toJSONSchema(req.schema),           // structured output: JSON schema
          options: { temperature: this.cfg.temperature, num_ctx: this.cfg.numCtx, seed: 42 },
          keep_alive: this.cfg.keepAlive,
        }),
      });
      if (res.status === 404) return { ok: false, reason: 'model-missing', detail: model };
      if (!res.ok) return { ok: false, reason: 'error', detail: `HTTP ${res.status}: ${await res.text()}` };

      const body = (await res.json()) as { message: { content: string } };
      let parsed: unknown;
      try { parsed = JSON.parse(body.message.content); }
      catch { return { ok: false, reason: 'invalid-output', detail: 'not valid JSON' }; }

      const result = req.schema.safeParse(parsed);
      if (!result.success) return { ok: false, reason: 'invalid-output', detail: result.error.message.slice(0, 500) };
      return { ok: true, data: result.data, model, cached: false, ms: Date.now() - started };
    } catch (e: any) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return { ok: false, reason: 'timeout' };
      return { ok: false, reason: 'unreachable', detail: String(e?.message ?? e) };
    }
  }
}
```

Notes:
- `format` with a JSON schema makes Ollama constrain output to that shape (structured outputs). Still validate with zod, because constrained output can be schema-valid but semantically wrong.
- `temperature: 0` + fixed `seed` gives repeatable outputs for the same model version, which matters for reports and caching.
- Also put the schema in the prompt in plain words (the "Return JSON with fields…" line). It helps smaller models.
- As built (`src/llm/ollama.ts`), the code above differs in four ways: no fallback model (`llm.fallbackModel` is ignored with a warning); a warm-up call (`messages: []`, with `keep_alive`) loads the model once per process under `llm.loadTimeoutMs` (default 180 s) before the first request; an answer with `done_reason: "length"` is `invalid-output` without a repair; the cache is not in the provider but in `runTask`, after redaction (decisions.md "LLM cache").
- `think: false` on `/api/chat` is required for qwen3.5; on the OpenAI-compatible `/v1` endpoint the same switch is `reasoning_effort: "none"`.
- `llm.host` is refused at config load unless it is `127.0.0.1`, `localhost` or `[::1]`.
- Redaction is not the provider's job: `runTask` (`src/llm/run.ts`) redacts and trims before calling `generate`, and `LlmRequest.user` has the `Redacted` type, so a provider cannot be given raw text. Redaction cannot be turned off, so the config has no `redact` switch; the `prepare` step above lives in `runTask`.
- Streaming isn't needed here (batch CLI). Add it only if you build an interactive UI.

---

## 5. Task definitions

One file per task in `src/llm/tasks/`, each exporting the schema, prompt builder, version and fallback.

### 5.1 `flaky.root-cause`

```ts
// src/llm/tasks/flaky-root-cause.ts
import { z } from 'zod';

export const version = 'v1';

export const schema = z.object({
  likelyCause: z.enum([
    'race-condition', 'unstable-locator', 'test-data-collision', 'environment',
    'network-dependency', 'animation-or-timing', 'order-dependency', 'app-bug', 'unknown',
  ]),
  explanation: z.string().max(600),
  suggestedFix: z.string().max(600),
  evidence: z.array(z.string().max(200)).max(5),   // quotes from the input that support the claim
  confidence: z.enum(['low', 'medium', 'high']),
});
export type RootCause = z.infer<typeof schema>;

export const system = `You are a senior Playwright test engineer diagnosing flaky end-to-end tests.
Rules:
- Use ONLY the evidence given. If it is not enough, answer likelyCause "unknown" with confidence "low".
- "evidence" must quote short fragments copied from the input.
- Prefer fixes that follow Playwright best practice: web-first assertions, getByRole/getByTestId locators,
  waiting on state not time, isolated test data, no fixed sleeps.
- Respond with JSON only.`;

export function buildUser(input: {
  testTitle: string; file: string; flakeRate: number; category: string;
  p50ms: number; p95ms: number; errors: string[]; sourceExcerpt: string;
}): string {
  return [
    `Test: ${input.testTitle} (${input.file})`,
    `Flake rate: ${(input.flakeRate * 100).toFixed(1)}%, rule-based category: ${input.category}`,
    `Duration p50=${input.p50ms}ms p95=${input.p95ms}ms`,
    `Recent errors:`,
    ...input.errors.slice(0, 3).map((e, i) => `--- error ${i + 1} ---\n${e}`),
    `Test source (excerpt):`,
    '```ts', input.sourceExcerpt, '```',
    `Return JSON with: likelyCause, explanation, suggestedFix, evidence[], confidence.`,
  ].join('\n');
}

export function fallback(category: string): RootCause {
  const hints: Record<string, string> = {
    locator: 'Use getByRole/getByTestId, check for duplicate matches, assert visibility before acting.',
    timeout: 'Replace fixed waits with web-first assertions; check slow backend calls; review timeouts.',
    'test-data': 'Generate unique data per test (worker index + timestamp) and clean up afterwards.',
  };
  return {
    likelyCause: 'unknown', explanation: 'Rule-based hint (AI unavailable).',
    suggestedFix: hints[category] ?? 'Inspect the trace (npx playwright show-trace) for the failing attempt.',
    evidence: [], confidence: 'low',
  };
}
```

**Input building:** the source excerpt is the test body found by title in the spec file (use ts-morph to locate the `test('<title>', …)` call), capped at about 150 lines. Error stacks are trimmed to the first 15 lines, with `node_modules` frames removed.

### 5.2 `flaky.categorize`

```ts
export const schema = z.object({
  category: z.enum(['timeout','locator','assertion','network','navigation','test-data','environment','unknown']),
  confidence: z.enum(['low','medium','high']),
});
```
Only called for errors the regex rules left as `unknown`. Results with `low` confidence are stored but shown as `unknown (AI guess: …)`.

### 5.3 `risk.suggest-impact`

```ts
const rating = z.number().int().min(1).max(5);
export const schema = z.object({
  revenue: rating, usersAffected: rating, dataIntegrity: rating, regulatory: rating, reputation: rating,
  reasons: z.record(z.string(), z.string().max(200)),
  questionsForClient: z.array(z.string().max(200)).max(5),
});
```
Output is printed only (stdout or `--json`): no file is written, and **never** `features.yaml` (decisions.md "risk.suggest-impact", G1). You review it and copy what you agree with. The audit report states that impact ratings were confirmed with the client.

### 5.4 `risk.rationale` and `report.summary`

`risk.rationale` (as built, decisions.md "risk.rationale"):
```ts
export const schema = z.object({
  rationale: z.string().min(1).max(400),                       // 2–3 sentences
  questionsForClient: z.array(z.string().min(1).max(200)).max(3),
});
```
`report.summary` (v2, 2026-12-25: coverage as "Fully tested ... P0 0 of 1"; only listed P0/P1 gaps are critical, and grounding drops a bullet calling a P2/P3 feature critical or urgent):
```ts
export const schema = z.object({
  bullets: z.array(z.string().max(220)).min(1).max(5),
});
```
Input is the computed view-model only (numbers, names, tiers), with no source code. That keeps prompts small and the text grounded.

---

### 5.5 As built (v0.3 item 4)
- `src/llm/tasks/flaky-categorize.ts`, `flaky-root-cause.ts`; `src/cli/flaky-ai.ts` runs them for `flaky --ai`.
- The root-cause prompt also gives the tier and the flaky/runs count, and puts the instruction line in the system prompt so trimming never cuts it.
- The test source is found with the TypeScript compiler API (`src/adapters/test-source.ts`), not ts-morph.
- §7.3's grounding is narrower for numbers: only a rate, a k/n run count or a tier that contradicts the computed values drops an answer (decisions.md "AI contradiction check").
- Prompt budget: 3 characters per token, not §7.1's 4 (decisions.md "Prompt budget").
- `flaky.root-cause` v2 adds a definition per `likelyCause` to the system prompt (decisions.md "Likely-cause definitions").

### 5.6 As built (v0.5 item 3, PR 1 of 3)
- `src/llm/tasks/risk-rationale.ts`; `src/cli/assess-ai.ts` runs it for `assess --ai`, one call per feature.
- Grounding: `ungrounded()` in `src/llm/grounding.ts` (decisions.md "AI grounding for text"). One failed check drops the whole answer.
- A feature without a grounded answer gets the computed sentence (`src/core/risk/rationale.ts`), labelled "computed (rule-based, no AI answer)", never as AI.
- The ask, count and stop logic is shared with `flaky --ai` (`src/cli/ai-ask.ts`).
- v3 (2026-12-25): ratings are written as in the report ("Data integrity 5"), never camelCase.
- v2 (2026-12-25): when the safety floor raised the tier, the prompt says so in a sentence ("the score 4.08 alone gives P3. The tier was raised to P1 because dataIntegrity is rated 5 ... The score did not change.") instead of `Override: P3 -> P1 (dataIntegrity)`, and the system prompt says the tier then comes from the rule, not the score. The eval counts a floor case as ungrounded unless the answer says the floor raised the tier.

### 5.7 As built (v0.5 item 3, PR 2 of 3)
- `src/llm/tasks/report-summary.ts`; `src/cli/audit-ai.ts` runs it, and `risk.rationale` for P0/P1 features, for `report audit --ai` (decisions.md "report.summary").
- §7.3's summary rule is `groundSummary()` in `src/llm/grounding.ts`: each bullet passes `ungrounded()` or is dropped.
- The status, provider and cache setup is shared with `assess --ai` (`aiProject` in `src/cli/assess-ai.ts`).

### 5.8 As built (v0.5 item 3, PR 3 of 3)
- `src/llm/tasks/risk-suggest-impact.ts`; `src/cli/assess-suggest.ts` runs it for `assess --ai --suggest`, one call per feature, printing current -> suggested per dimension.
- `reasons` is keyed by the five dimensions (all optional); `questionsForClient` up to 5.
- Input: name, id, the optional features.yaml `description` and the paths, plus the 03 §1.1 scale in the system prompt. The current ratings are not given.
- No grounding: the ratings are a judgement for the consultant (A9 scores schema-valid only).

## 6. Redaction (`src/llm/redact.ts`)

Run before anything reaches the model and before anything is cached, even locally, because cached text can end up in reports:

| Pattern | Replace with |
|---|---|
| Emails | `<email>` |
| JWTs (`eyJ…\.…\.…`) | `<jwt>` |
| Bearer / API-key-looking strings (`(sk|pk|api|key|token)[-_]?[A-Za-z0-9]{16,}`) | `<secret>` |
| URL query strings | keep path, replace `?…` with `?<redacted>` |
| PH mobile numbers (`(\+63|0)9\d{9}`) | `<phone>` |
| Long digit runs (≥ 12, e.g. card or account numbers) | `<number>` |
| Client domain (from config `project.redactDomains`) | `<client-domain>` |

Unit-test every pattern with positive and negative cases.

---

## 7. Guardrails

### 7.1 Budget and context
- Estimate tokens as `chars / 4`. Keep the prompt under about 60% of `numCtx` and leave room for the answer.
- If an input is too big: errors first (most informative), then source, truncating the source.

### 7.2 Concurrency
- Process tasks through a queue with `maxConcurrency` (default 1, use `p-limit`). Laptop GPUs and CPUs choke on parallel generation.
- Show progress: `flaky --ai: analysing 12 tests [4/12]`.

### 7.3 Grounding checks (post-validation)
- `evidence[]` strings must appear (case-insensitive substring) in the input. If none do, downgrade confidence to `low`.
- Report summary bullets that contain a number not present in the view-model are dropped.
- Suggested impact ratings are never auto-applied.

### 7.4 Caching
- Key = sha256(task + promptVersion + model + system + user).
- Bumping `promptVersion` invalidates old answers automatically.
- `bake-verify cache clear [--task <id>]`.

### 7.5 Transparency
- Every stored AI output records `model`, `promptVersion` and timestamp.
- Reports show "AI-assisted (model: qwen3.5:9b-q8_0, prompt v1)" in the appendix.

---

## 8. `bake-verify doctor`

Checks, in order, printing PASS / WARN / FAIL / SKIP with a fix line (decisions.md "Doctor"):

0. Config loads and validates (every later check needs it; on failure they are SKIP)
1. Node version as in `package.json` `engines` (≥ 24.15)
2. git available; `project.repoPath` is a git repo
3. DB writable, migrations current (read-only: doctor never creates or migrates the file)
4. Ollama reachable at `llm.host` (`GET /api/version`)
5. Primary model pulled (`GET /api/tags`); otherwise print `ollama pull <model>`
6. `llm.fallbackModel` set: warning that it is ignored (no fallback model since v0.3)
7. Test generation: a tiny structured request with a 30 s timeout, cache off (it never reads or writes `llm_cache`); prints load and answer latency. If it's slower than 20 s, suggest a smaller model

Exit code 0 if the non-AI checks pass (AI problems are warnings, since the tool works without AI).

---

## 9. Evaluating models (pick by data, not vibes)

`test/evals/` holds labeled cases you collect from real (anonymized) failures:

```
test/evals/
  categorize.jsonl     # {"error": "...", "expected": "locator"}
  root-cause.jsonl     # {"input": {...}, "expectedCause": "test-data-collision"}
```

`pnpm eval --task flaky.categorize --model qwen3.5:9b-q8_0` reports:
- accuracy vs labels
- schema-valid rate (first try / after repair)
- p50/p95 latency
- the rate of "unknown"

Start with about 30 labeled cases per task and grow them from client work. Re-run evals whenever you change a prompt (bump `promptVersion`) or try a new model. Record the results in `docs/model-evals.md`, which also makes good LinkedIn content.

---

## 10. Testing the integration

| Level | How |
|---|---|
| Unit | Tasks: prompt builders produce expected strings (snapshot), schemas accept/reject fixtures, fallbacks |
| Provider | Mock `fetch` (or `msw`): success, invalid JSON → repair → success, 404 → model-missing, timeout, unreachable |
| Contract | Optional `OLLAMA_IT=1 pnpm test:it` hits a real local Ollama with a tiny model; skipped in CI |
| Evals | §9, run manually |

CI (GitHub Actions) runs unit + provider tests only, with `llm.enabled=false`. CI never needs Ollama.
