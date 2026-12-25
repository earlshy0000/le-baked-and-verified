# 05 — Roadmap & GitHub Workflow

Assumes about 6–8 hours a week alongside a full-time job. Each milestone ends with something you can use on real work.

## Milestones

### v0.1 — Risk assessment (weeks 1–3)
- [x] Repo setup: pnpm, TS strict, vitest, ESLint (incl. the core import rule), Prettier, GitHub Actions CI
- [x] Config + features.yaml schemas (zod) and `init`
- [x] `core/risk`: impact, likelihood, score, tiers, override, cadence + all tests from 03 §5
- [x] `adapters/git`: churn per glob
- [x] `assess` command → table + JSON
- [x] Markdown audit report (no HTML yet)
- **Done when:** you can run an assessment on a demo project and the worked examples pass as tests

### v0.2 — Results ingest + flakiness (weeks 4–6)
- [x] SQLite + migrations
- [x] Playwright JSON adapter (nested suites, retries, idempotent)
- [x] Allure adapter
- [x] `core/flaky`: detect, Wilson rank, categorize, durations
- [x] `ingest`, `flaky` commands
- **Done when:** a month of real-shaped results produces a sensible flake ranking (met on the synthetic demo month, `test/e2e/flaky-demo.test.ts`; check again on a real project's month)

### v0.3 — Ollama (weeks 7–9)
- [x] `LlmProvider`, `NullProvider`, `FakeProvider`
- [x] `OllamaProvider` with structured output, `think: false`, repair, warm-up, timeout (no fallback model)
- [x] Redaction + cache (no `cache clear` command yet)
- [x] Tasks: `flaky.categorize`, `flaky.root-cause`
- [x] `doctor`
- [x] Eval harness + first 30 labeled cases
- **Done when:** `flaky --ai` works locally, and everything still works with Ollama stopped (met 2026-12-23 on the demo: with Ollama unreachable every command exits 0 and `flaky --ai` prints the `--no-ai` report and one warning)

### v0.4 — Selection (weeks 10–11)
- [x] Import graph (TypeScript compiler API, not ts-morph)
- [x] `core/select` with all safety rules
- [x] `select` command, three output formats
- [x] Example GitHub Actions workflow using `select` in `examples/`

### v0.5 — Client-ready reports (weeks 12–14)
- [x] HTML templates (audit, monthly, flake) + PDF via Playwright
- [x] Risk matrix chart (inline SVG)
- [x] `risk.suggest-impact`, `risk.rationale`, `report.summary` AI tasks + grounding checks
- [x] AI review checklist printed by `report`
- **Done when:** you'd hand the audit PDF to a paying client

### v1.0 — First client (in parallel from week ~8)
- [ ] Use it on the first real audit; fix whatever hurt
- [ ] Public README with a demo GIF, MIT license, first release tag
- [ ] Case study post

### v1.1 — Local dashboard (decisions.md "Dashboard")
- [ ] `dashboard`: sidebar (projects, features with tier dots), the four cards with sparklines and change vs the previous period
- [ ] Failures by cause (stacked, 7d/30d/90d) and the searchable flaky table with per-test detail
- [ ] Runs-per-day heatmap and the risk page
- [ ] Light and dark themes, Export PDF
- [ ] `--open` on flaky, report and assess
- [ ] Playwright reporter that ingests a run and opens the dashboard; npm `exports`
- **Done when:** a test engineer installs it in their project, runs the suite and gets the dashboard without typing another command

## Setting it up on your machine and GitHub

```bash
# 1. put these docs in a new folder
mkdir bake-verify && cd bake-verify
# (copy README.md, AGENTS.md, docs/ here)

# 2. init
git init -b main
pnpm init
pnpm add commander zod yaml ts-morph eta p-limit
pnpm add -D typescript tsx vitest @types/node eslint prettier
npx tsc --init   # then set "strict": true, "module": "NodeNext", "outDir": "dist"

# 3. ignore private stuff from the first commit
cat > .gitignore <<'EOF'
node_modules/
dist/
.bake-verify/
*.sqlite
clients/
business/
.env
reports/
EOF

# 4. first commit + push (gh CLI)
git add -A && git commit -m "docs: project plan"
gh repo create bake-verify --private --source=. --push
# switch to public later when v0.3 is ready to show
```

## Working conventions

- **Branches:** `main` is always green; `feat/<thing>`, `fix/<thing>`; PRs even when solo (CI runs on them)
- **Commits:** Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`)
- **Issues:** one per checklist item above; label `core`, `adapter`, `llm`, `report`, `business`
- **CI (GitHub Actions):** install → lint → typecheck → `vitest run` (AI disabled). Add coverage reporting for `src/core` (target ≥ 90%)
- **Releases:** tag `v0.x.0` at each milestone with a short changelog

## Definition of done (every PR)
- [ ] Logic in `core/` is pure and unit tested
- [ ] Works with `--no-ai`
- [ ] No client data in fixtures (anonymize first)
- [ ] Docs updated if behavior or config changed
