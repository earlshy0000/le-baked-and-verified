# Progress log

<!-- One entry per session. Newest first. -->

## 2026-12-25 (audit fixes 4: plain labels)
- **Done:** plain rating names, Notes column with the raised tier and data notes, appendix in words; risk.rationale v3 and report.summary v3.
- **Next:** dashboard part 2 (Earl: a feature opens its tests, a card opens its details), then the audit layout PR.

## 2026-12-25 (audit fixes 3: section 5)
- **Done:** audit section 5 from the ingested results (pass rate, flake top 10, slow tests); left out, with the later sections renumbered, when nothing is ingested.
- **Next:** audit fix 4, plain labels and data notes.

## 2026-12-25 (audit fixes 2: coverage line, Why P0)
- **Done:** "Fully tested: P0 0 of 1" in the summary and its prompt (report.summary v2), a grounding check against calling a P2/P3 feature critical; the computed rationale reads "Why P1: score 4.2 ..." in plain words.
- **Next:** audit fix 3, section 5 from ingested results.

## 2026-12-25 (audit fixes 1: safety floor)
- **Done:** no test asserts elapsed time (#50); risk.rationale v2 explains the safety floor in plain words, with an 11th eval case.
- **Next:** audit fix 2, the plain coverage line and "Why P0:".

## 2026-12-25 (dashboard, PR 1 of 6)
- **Done:** `bake-verify dashboard`: sidebar, four cards with sparklines and change vs the previous period; the monthly metrics moved to core/report/metrics.ts and are shared.
- **Next:** v1.1 item 2, failures by cause and the flaky table.

## 2026-12-25 (rename)
- **Done:** suite-health is now bake-verify; the old config file and data folder still work, with a warning.
- **Next:** the PDF fixes (Earl's list), then the dashboard plan.

## 2026-12-24 (grounding: ratings)
- **Done:** "<dimension> N/5" and "N out of 5" are checked as a rating, not a k/n; the demo audit with --ai as HTML and PDF for Earl.
- **Open questions:** whether v0.5's "Done when" is met (Earl, from the demo PDF).
- **Next:** v1.0 item 1: the first real audit.

## 2026-12-24 (AI review checklist)
- **Done:** `report audit --ai` prints the review checklist of AI sections (03 §4.4); v0.5 item 4 ticked; every v0.5 checklist item is now done.
- **Open questions:** whether v0.5's "Done when" (you'd hand the audit PDF to a paying client) is met: Earl to judge from a real PDF.
- **Next:** v1.0 item 1: use it on the first real audit.

## 2026-12-24 (risk.suggest-impact)
- **Done:** `assess --ai --suggest` (print only), the optional features.yaml `description`, the k/n and dimension-value grounding rules; v0.5 item 3 ticked.
- **Open questions:** none.
- **Next:** v0.5 item 4: the AI review checklist printed by `report`.

## 2026-12-24 (report.summary)
- **Done:** `report audit --ai`: `report.summary` v1 in section 1, the P0/P1 rationale in section 3, the AI-assisted appendix line; per-bullet grounding.
- **Open questions:** none.
- **Next:** v0.5 item 3, PR 3 of 3: `risk.suggest-impact` (`assess --ai --suggest`), print only (G1).

## 2026-12-24 (risk.rationale)
- **Done:** `assess --ai` with `risk.rationale` v1, text grounding, the computed fallback sentence; eval 10/10 grounded.
- **Open questions:** none.
- **Next:** v0.5 item 3, PR 2 of 3: `report.summary` (`report audit --ai`).

## 2026-12-24 (risk matrix)
- **Done:** audit section 2, the risk matrix: inline SVG in HTML and PDF, a number grid in Markdown.
- **Open questions:** none.
- **Next:** v0.5 item 3: the `risk.suggest-impact`, `risk.rationale` and `report.summary` AI tasks with grounding checks (an AI item: plan with decisions first).

## 2026-12-24 (monthly report)
- **Done:** `report monthly` as Markdown, HTML and PDF (03 §4.2, M1–M8). v0.5 item 1 is complete.
- **Open questions:** none.
- **Next:** v0.5 item 2: the risk matrix chart (inline SVG).

## 2026-12-24 (flake report)
- **Done:** `report flake` as Markdown, HTML and PDF (03 §4.2a), from the same FlakyReport as `flaky`.
- **Open questions:** none.
- **Next:** v0.5 item 1, PR 3 of 3: the monthly report (new core metrics; plan with decisions first).

## 2026-12-24 (HTML and PDF audit)
- **Done:** `report audit --format html|pdf` (R1–R5): escaping `html` templates, a self-contained page, PDF with playwright-core (Chromium, else Chrome).
- **Open questions:** none.
- **Next:** v0.5 item 1, PR 2 of 3: the flake report as HTML/PDF.

## 2026-12-23 (example workflow)
- **Done:** `examples/github-actions/playwright-select.yml` with README (W1–W4); its select and run steps tested in bash.
- **Open questions:** none.
- **Next:** v0.5 item 1, HTML templates (audit, monthly, flake) + PDF via Playwright. v0.4 is complete (it has no "done when" line).

## 2026-12-23 (select command)
- **Done:** `bake-verify select` with files, grep and json (C1–C4); `changedFiles` in adapters/git.ts.
- **Open questions:** none.
- **Next:** v0.4 item 4, an example GitHub Actions workflow using `select`.

## 2026-12-23 (core/select)
- **Done:** `selectSpecs` with 03 §3.2–3.4 and S1–S6; unresolved imports labelled local or package.
- **Open questions:** none.
- **Next:** v0.4 item 3, the `select` command with three output formats.

## 2026-12-23 (import graph)
- **Done:** v0.3 "done when" checked on the demo; `buildImportGraph` with the TypeScript compiler API, tsconfig path aliases, `select.testMatch`, unresolved imports recorded.
- **Open questions:** for v0.4 item 2, how select treats unresolved imports (on the demo every spec has `@playwright/test` unresolved, since it has no node_modules) and a changed testDir file no spec imports.
- **Next:** v0.4 item 2, `core/select` with all safety rules.

## 2026-12-23 (eval harness)
- **Done:** `pnpm eval` with 30 labeled cases per task; first results in `docs/model-evals.md`.
- **Open questions:** none.
- **Next:** v0.3 "done when" check (`flaky --ai` locally, everything with Ollama stopped), then v0.4 item 1, ts-morph import graph.

## 2026-12-23 (doctor)
- **Done:** warm-up sends `num_ctx` (#27); `doctor` with PASS/WARN/FAIL/SKIP, read-only database check, generation check with the cache off (`runTask` `cacheMode: 'off'`).
- **Open questions:** none.
- **Next:** v0.3 item 6, eval harness + first 30 labeled cases.

## 2026-12-21 (root-cause v2)
- **Done:** likely-cause definitions in the `flaky.root-cause` prompt (v2); demo specs with the demo test titles; the email redaction pattern made linear (27 s to 40 ms on 200,000 characters).
- **Open questions:** none.
- **Next:** v0.3 item 5, `doctor`.

## 2026-12-21 (flaky --ai tasks)
- **Done:** `flaky.categorize` and `flaky.root-cause` (`src/llm/tasks/`), grounding and the contradiction check, `testSourceExcerpt`, `recentFailures`, `src/cli/flaky-ai.ts`, AI columns and notes in `flaky`, `--json` with `ai`; redirect fix and redacted-key test (#24). Local run on the demo month: 3 notes in 37 s, then 1 s from the cache.
- **Open questions:** the local model picked `test-data-collision` for a duplicate-locator error and `race-condition` for a 503; the eval harness (item 6) should measure likely-cause accuracy.
- **Next:** v0.3 item 5, `doctor`.

## 2026-12-21 (LLM cache)
- **Done:** `src/llm/cache.ts` (`cacheKey`, `LlmCache`), `src/adapters/llm-cache.ts` (`llm_cache`), cache in `runTask` after redaction; `LlmProvider.model`; `flaky --no-cache`.
- **Open questions:** none.
- **Next:** v0.3 item 4, the `flaky.categorize` and `flaky.root-cause` tasks.

## 2026-12-21 (OllamaProvider)
- **Done:** `src/llm/ollama.ts` (`/api/chat`, `think: false`, structured output, one repair, warm-up with `loadTimeoutMs`, failure mapping, `health()` with the pull command); `src/llm/select.ts`; `flaky --ai` / `--no-ai` (provider check only); `llm.fallbackModel` ignored with a warning; `OLLAMA_IT=1` test passing against local `qwen3.5:9b-q8_0` (load about 6.5 s, answers 1.7 to 6.3 s).
- **Open questions:** none.
- **Next:** v0.3 item 3, the cache.

## 2026-12-21 (LLM provider)
- **Done:** EPIPE fix (#20); `src/llm/` provider interface, `NullProvider`, `runTask` (redact, trim, never throws), redaction (brought forward from item 3), `withAi`; `FakeProvider` in `test/llm/`; `llm.host` localhost only; model `qwen3.5:9b-q8_0`, no fallback model; `CATEGORY_DEFINITIONS`.
- **Open questions:** none.
- **Next:** v0.3 item 2, OllamaProvider (`think: false`).

## 2026-12-21 (ingest + flaky commands)
- **Done:** migration 0002 (`test_result.expected_status`, `test_case.annotations` + `meta_started_at`); migration race fixed (`BEGIN IMMEDIATE` + re-check); `src/adapters/results-db.ts` (`storeReport` in one transaction, idempotent, newest-run tags, cross-format warning; `readFlakyInput`); `tierByTestFile`; `bake-verify ingest` and `bake-verify flaky`; `scripts/demo-results.ts` (a month of synthetic results, built by `pnpm demo`); 5xx-before-assertion fix (#18).
- **v0.2 "Done when" (a month of real-shaped results produces a sensible flake ranking):** met on synthetic data. `test/e2e/flaky-demo.test.ts` ingests the demo month through the CLI (and again: all "already ingested"), and `flaky --json` ranks the P0 checkout flake first (escalated), the slow timeout test at quarantine, the commit-flaky test at investigate, 4 stable tests and 1 test with too few runs. Still to do: the same check on a real project's month.
- **Open questions:** none.
- **Next:** v0.3, Ollama.

## 2026-12-21 (core/flaky)
- **Done:** `src/core/flaky/` detect (window, retry and commit flakes, failed runs only in commit groups), rank (clamped Wilson, status, order, P0 escalation), categorize (03 §2.5 rules + fix hints), durations (p50/p95, slow), `analyzeFlakiness`; a synthetic month in the tests; Allure follow-up (#16): repeated `Retry=N` warning and titles with ` › `.
- **Open questions:** for ingest: `test_case` needs `expected_status` (0002 migration), and the test → feature tier mapping for escalation.
- **Next:** v0.2 item 5, `ingest` and `flaky` commands.

## 2026-12-21 (Allure adapter)
- **Done:** `src/adapters/allure.ts` (`readAllureDir`, `parseAllureResults`): allure-playwright result files → the same rows as the Playwright adapter, grouped by our test id with a historyId cross-check, attempts by start, broken → failed, unknown → interrupted, warnings for a folder with several runs (time gap, repeated `Retry=N`), describes taken from the `titlePath` array so titles with ` › ` keep their ids; shared types and helpers moved to `src/adapters/results.ts`; review fixes (#14) for repeat-each, PR branch and negative durations.
- **Open questions:** none.
- **Next:** v0.2 item 4, `core/flaky`.

## 2026-12-21 (Playwright JSON adapter)
- **Done:** `src/adapters/playwright-json.ts` (`parsePlaywrightJson`: zod-checked report → test_case / test_run / test_result rows, repo-relative file paths, outcomes with flaky separate, commit/branch/CI url resolution, `--repeat-each` refused); `src/core/flaky/outcome.ts` mirroring Playwright 1.66.1; fixtures from a throwaway 1.66.1 run plus two hand-made ones.
- **Open questions:** for ingest: `test_case` has no columns for annotations or expectedStatus (0002 migration or a JSON column).
- **Next:** v0.2 item 3, the Allure adapter.

## 2026-12-20 (SQLite + migrations)
- **Done:** `src/adapters/db.ts` (`openDb`, `migrate`, `resolveDbPath`) on `node:sqlite`; `migrations/0001_initial.sql` from 02 §6; `db:` optional; `init` adds `.bake-verify/*.sqlite` to `.gitignore`; `engines` raised to `>=24.15`.
- **Open questions:** none.
- **Next:** v0.2 item 2, the Playwright JSON adapter.

## 2026-12-20 (report audit)
- **Done:** `bake-verify report audit` writing a Markdown audit (03 §4.1): view-model in `src/core/report/model.ts`, renderer and writer in `src/adapters/report-markdown.ts`, `fixed()`/`overrideNote()` shared in `src/core/report/format.ts`; e2e on the demo project.
- **Open questions:** none.
- **Next:** v0.1 is complete apart from the "Done when" check; v0.2 starts with SQLite + migrations.

## 2026-12-20 (assess)
- **Done:** `bake-verify assess [-c] [--json]` (`src/cli/assess.ts`), test-file listing and coverage input (`src/adapters/test-files.ts`, `fs.glob`), single-ranked-feature warning in core, `examples/demo-project/` plus `pnpm demo`, end-to-end tests on the demo.
- **Open questions:** none.
- **Next:** v0.1 item 6, the Markdown audit report.

## 2026-12-19 (adapters/git)
- **Done:** `src/adapters/git.ts` `churnByFeature` (one `git log --numstat` via `execFile`, renames, binary files, empty repo, shallow-clone warning, `path.posix.matchesGlob`); `engines` raised to `>=24.8`.
- **Open questions:** none.
- **Next:** v0.1 item 5, the `assess` command (table + JSON).

## 2026-12-19 (core/risk)
- **Done:** `src/core/risk` (impact, likelihood, churn percent rank, coverageGap, score, tier, P1 safety floor with `inputs.overrides[]`, cadence) with tests for every risk row of 03 §5; concrete inputs for the profile-edit and payment-webhook examples written into 03 §1.5.
- **Open questions:** none.
- **Next:** v0.1 item 4, `adapters/git` churn per glob.

## 2026-12-19
- **Done:** `pnpm dev -- <cmd>` fix (#2); move to Node 24 LTS (#3); config and features.yaml zod schemas (`src/config/schema.ts`), `loadProject` / `writeTemplates` (`src/adapters/config-file.ts`), `bake-verify init [--force] [--json]`, `BakeVerifyError` printed as error + hint.
- **Open questions:** none. Follow-up: `tags` optional (default `[]`), `tierThresholds` must be p0 > p1 > p2, `init` names existing files relative to the folder.
- **Next:** v0.1 item 3, `core/risk` with the 03 §5 tests.

## YYYY-MM-DD
- **Done:**
- **Open questions:**
- **Next:**
