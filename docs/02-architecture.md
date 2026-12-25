# 02 — Architecture

## 1. Stack

| Concern | Choice | Why |
|---|---|---|
| Language | TypeScript (strict), Node 24.15+ (dev and CI on 24 LTS) | Matches the Playwright stack you already use |
| CLI | `commander` | Simple, typed |
| Validation and config | `zod` + `yaml` | One schema for config, inputs and LLM outputs |
| Storage | SQLite via Node's built-in `node:sqlite` (see decisions.md) | Local, zero-ops, fast, one file per client |
| Git | `child_process` `execFile('git', …)`, no shell (see decisions.md) | Churn and diff data |
| TS parsing | TypeScript compiler API (`typescript`, already a dependency; see decisions.md "Import graph") | Import graph for change mapping |
| Templating | An escaping `html` tagged template in TypeScript (`src/adapters/render.ts`) → HTML; Playwright `page.pdf()` (`playwright-core`) → PDF (see decisions.md "HTML reports") | Reports |
| LLM | `ollama` npm package behind an `LlmProvider` interface | Local AI, swappable |
| Tests | `vitest` | Fast, TS-native |
| Lint/format | ESLint + Prettier | |
| Package manager | pnpm | |

## 2. Repo layout

```
bake-verify/
├─ src/
│  ├─ cli/                  # commander commands, thin, no logic
│  │  ├─ index.ts
│  │  ├─ assess.ts
│  │  ├─ ingest.ts
│  │  ├─ flaky.ts
│  │  ├─ flaky-ai.ts        # flaky --ai: the two tasks, limit, grounding, failure handling
│  │  ├─ select.ts
│  │  ├─ report.ts
│  │  └─ doctor.ts          # environment + Ollama health check
│  ├─ core/                 # pure business logic, no I/O, 100% unit tested
│  │  ├─ risk/
│  │  │  ├─ score.ts
│  │  │  ├─ likelihood.ts
│  │  │  └─ tiers.ts
│  │  ├─ flaky/
│  │  │  ├─ types.ts        # FlakyInput (runs, tests, attempts) and FlakyConfig
│  │  │  ├─ outcome.ts      # per-test outcome of one run (mirrors Playwright)
│  │  │  ├─ detect.ts       # window, retry and commit flakes, counts
│  │  │  ├─ rank.ts         # Wilson score, status, ordering
│  │  │  ├─ categorize.ts   # rule-based error categories + fix hints
│  │  │  ├─ durations.ts    # p50/p95, slow
│  │  │  └─ analyze.ts      # the flaky report the `flaky` command prints
│  │  ├─ select/
│  │  │  └─ select.ts
│  │  └─ report/
│  │     └─ model.ts        # builds the report view-model
│  ├─ adapters/             # I/O
│  │  ├─ playwright-json.ts # parse Playwright JSON reporter output
│  │  ├─ allure.ts          # parse allure-results/*.json
│  │  ├─ results.ts         # row types + id/commit helpers shared by the result adapters
│  │  ├─ git.ts
│  │  ├─ import-graph.ts    # TypeScript compiler API
│  │  ├─ db.ts              # SQLite + migrations
│  │  ├─ results-db.ts      # store parsed reports, read them back for core/flaky
│  │  ├─ llm-cache.ts       # LlmCache on the llm_cache table
│  │  ├─ test-source.ts     # a test's body by title path (TypeScript compiler API)
│  │  └─ render.ts          # HTML/PDF
│  ├─ llm/
│  │  ├─ provider.ts        # LlmProvider interface
│  │  ├─ ollama.ts          # OllamaProvider
│  │  ├─ null.ts            # NullProvider (AI off)
│  │  ├─ run.ts             # runTask: redact + trim, then the provider; never throws
│  │  ├─ select.ts          # providerFor (--ai / --no-ai, llm.enabled) + the one AI status line
│  │  ├─ attach.ts          # withAi: AI output next to computed values, never in them
│  │  ├─ grounding.ts       # evidence check + the contradiction check (rates, counts, tiers)
│  │  ├─ tasks/             # one file per AI task: schema + prompt + fallback
│  │  ├─ redact.ts
│  │  └─ cache.ts           # cacheKey + the LlmCache interface
│  ├─ config/
│  │  └─ schema.ts          # zod config schema
│  └─ types.ts
├─ migrations/              # SQL files
├─ test/
│  ├─ fixtures/             # sample Playwright JSON, allure results, git logs
│  └─ evals/                # labeled data for LLM evals
├─ docs/
├─ examples/demo-project/   # tiny Playwright project used in docs and tests
├─ AGENTS.md
└─ README.md
```

**Dependency rule:** `cli → adapters + core + llm`, `llm → core types only`, `core → nothing`. Core never imports adapters or llm. Enforce it with an ESLint `no-restricted-imports` rule.

## 3. CLI commands

```bash
bake-verify init                      # writes bake-verify.config.yaml + features.yaml template
bake-verify doctor                    # checks node, config, git, db, Ollama reachable, model pulled, a test answer
bake-verify assess [-c config] [--json] [--ai]  # risk-score features → tiers + cadence (--ai from v0.3)
bake-verify ingest <path...>          # load Playwright JSON / allure-results into the DB
bake-verify flaky [--since 30d] [--ai] # flake ranking + categories (+ AI root-cause hints)
bake-verify select --base main [--head HEAD] [--format grep|files|json]
bake-verify report <audit|monthly|flake> [-c config] [--out reports/] [--force] [--json] [--pdf] [--ai]  # v0.1: audit as Markdown
bake-verify dashboard [-c config...] [--out reports/dashboard.html] [--json]  # v1.1: the local dashboard, one offline page
```

Every command:
- exits non-zero on errors with a clear message
- supports `--json` for machine-readable output
- works fully with `--no-ai` (the default when Ollama is unreachable)

## 4. Config (`bake-verify.config.yaml`)

Projects set up before the rename keep working: `suite-health.config.yaml` and `.suite-health/` are found when the new names are missing, with one warning each (decisions.md "Tool name").

```yaml
project:
  name: acme-shop
  repoPath: ../acme-shop            # app/test repo to analyze
  testDir: tests                     # Playwright tests root
  pageObjectDir: tests/pages
  redactDomains: [acme-shop.example] # optional; replaced with <client-domain> before LLM calls (04 §6)

db: ./.bake-verify/acme-shop.sqlite

risk:
  impactWeights:                     # must sum to 1.0
    revenue: 0.30
    usersAffected: 0.25
    dataIntegrity: 0.20
    regulatory: 0.15
    reputation: 0.10
  likelihoodWeights:                 # must sum to 1.0
    churn: 0.35
    defectHistory: 0.30
    complexity: 0.20
    coverageGap: 0.15
  churnWindowDays: 90
  tierThresholds: { p0: 16, p1: 10, p2: 5 }   # score >= threshold
  floorP1IfImpact: 5                 # revenue/dataIntegrity/regulatory == 5 → at least P1

features:
  file: ./features.yaml

flaky:
  windowDays: 30
  minRuns: 5
  investigateRate: 0.02
  quarantineRate: 0.10

select:
  alwaysInclude: [P0]
  mappings:                          # source globs → feature ids
    - glob: "src/checkout/**"
      features: [checkout]
    - glob: "src/auth/**"
      features: [login, signup]
  fallbackOnUnknown: P1              # unmapped change → run P0 + P1
  # testMatch: ["**/*.e2e.ts"]       # optional: spec files, relative to testDir (default: Playwright's)

llm:
  enabled: true
  provider: ollama
  host: http://127.0.0.1:11434
  model: qwen3.5:9b-q8_0
  temperature: 0
  numCtx: 8192
  timeoutMs: 60000
  keepAlive: 10m
  maxConcurrency: 1
  cache: true
```

## 5. Feature inventory (`features.yaml`)

```yaml
features:
  - id: checkout
    name: Checkout & payment
    description: Card and wallet payment for orders; creates the order record.   # optional, ≤ 500 chars, for assess --ai --suggest
    paths: [/cart, /checkout]
    impact: { revenue: 5, usersAffected: 5, dataIntegrity: 4, regulatory: 3, reputation: 5 }
    complexity: 4          # 1-5, consultant judgment or from code metrics
    defectsLast90d: 3      # from the client's issue tracker
    tests: ["tests/checkout/**/*.spec.ts"]
    tags: ["@checkout"]
  - id: profile-edit
    name: Edit profile
    paths: [/account/profile]
    impact: { revenue: 1, usersAffected: 2, dataIntegrity: 3, regulatory: 2, reputation: 2 }
    complexity: 2
    defectsLast90d: 0
    tests: ["tests/account/profile.spec.ts"]
    tags: ["@profile"]
```

A `paths` entry is a route string or `{ path, tests? }`, so tests can be mapped per route (for the coverage-gap signal, 03 §1.2). Both the per-path `tests` and the feature-level `tests` are optional, and `tags` defaults to `[]`. In the config, `tierThresholds` must be `p0 > p1 > p2`. The schema lives in `src/config/schema.ts`; `select.mappings` may only name feature ids that exist here.

## 6. Data model (SQLite)

```sql
CREATE TABLE feature (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, json TEXT NOT NULL      -- full feature def
);

CREATE TABLE risk_assessment (
  id INTEGER PRIMARY KEY, feature_id TEXT REFERENCES feature(id),
  assessed_at TEXT NOT NULL, impact REAL, likelihood REAL, score REAL,
  tier TEXT CHECK (tier IN ('P0','P1','P2','P3')), cadence TEXT,
  inputs_json TEXT NOT NULL, ai_notes TEXT                         -- ai_notes nullable, labeled
);

CREATE TABLE test_case (
  id TEXT PRIMARY KEY,                     -- hash(file + titlePath + project)
  file TEXT NOT NULL, title_path TEXT NOT NULL, project TEXT, tags TEXT
);

CREATE TABLE test_run (
  id TEXT PRIMARY KEY,                     -- CI run id or hash of report file
  source TEXT CHECK (source IN ('playwright-json','allure')),
  commit_sha TEXT, branch TEXT, started_at TEXT, ci_url TEXT
);

CREATE TABLE test_result (
  run_id TEXT REFERENCES test_run(id), test_id TEXT REFERENCES test_case(id),
  attempt INTEGER NOT NULL,                -- 0 = first try, 1+ = retries
  status TEXT CHECK (status IN ('passed','failed','timedOut','skipped','interrupted')),
  duration_ms INTEGER, error_message TEXT, error_stack TEXT,
  PRIMARY KEY (run_id, test_id, attempt)
);

CREATE TABLE llm_cache (
  key TEXT PRIMARY KEY, task TEXT, model TEXT, prompt_version TEXT,
  output_json TEXT, created_at TEXT
);
```

Indexes: `test_result(test_id)`, `test_run(commit_sha)`, `risk_assessment(feature_id, assessed_at)`.

## 7. Data flow

```
features.yaml ─┐
git log ───────┼─► core/risk ─► tiers ─┐
issue counts ──┘                        │
                                        ├─► core/report ─► templates ─► HTML/PDF
playwright json / allure ─► ingest ─► DB ─► core/flaky ─┘
                                        │
git diff ─► import-graph + mappings ─► core/select ─► grep/files for CI

               llm/ (optional) adds: risk rationale, failure categories,
                                      root-cause hints, report narrative
```
