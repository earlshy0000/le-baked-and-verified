# Baked & Verified

**Where flaky tests get sorted and quality gets baked in.**

The CLI is `bake-verify`.

> A local-first QA toolkit for Playwright suites. It tells you **which tests matter** (risk tiering), **which tests lie** (flakiness), **which tests to run** (change mapping), and turns all of it into **client-ready reports**, with optional local AI through Ollama.

![bake-verify on the synthetic demo: assess, ingest, flaky, select and report](https://github.com/earlshy0000/le-baked-and-verified/raw/main/docs/demo.gif)

## Why this exists

AI test *generators* are crowded: Playwright ships its own planner, generator and healer agents, and funded startups sell "paste a URL, get tests". bake-verify doesn't compete with them. It sits **on top of** any Playwright suite, however it was written, and answers the questions generators don't:

- What breaks the business if it fails? → **P0–P3 risk tiers and run cadence** (`assess`)
- Which failures are noise? → **flake detection and ranking** (`ingest`, `flaky`)
- What should this PR run? → **diff-to-test selection** (`select`)
- What do I hand the client or my manager? → **audit, flake and monthly reports** as Markdown, HTML or PDF (`report`)

## Use it on your project

**1. Install and see your flaky tests and dashboard (nothing to configure):**

```bash
npm i -D bake-verify                 # Node 24.15+, in your Playwright repo
npx bake-verify init                 # writes two settings files that work as they are
```

Then, after each test run:

```bash
npx playwright test --reporter=json > results.json
npx bake-verify ingest results.json  # stores the run in .bake-verify/
npx bake-verify flaky                # flaky tests, failure types, fix hints
npx bake-verify dashboard            # writes reports/dashboard.html
```

Flaky tests get a status after about 5 runs each.

**2. Add risk tiers when you want them (optional):** `features.yaml` starts empty, with an example in its comments. List your most important features there, with how much each matters to the business (rated 1 to 5) and where its tests are:

```yaml
features:
  - id: checkout
    name: Checkout & payment
    paths: [/cart, /checkout]
    impact: { revenue: 5, usersAffected: 5, dataIntegrity: 4, regulatory: 3, reputation: 5 }
    complexity: 4          # 1-5
    defectsLast90d: 3      # bugs in the last 90 days
    tests: ["tests/checkout/**/*.spec.ts"]
```

To measure code churn and select tests per change, map source folders to features in `bake-verify.config.yaml` under `select.mappings` (for example `glob: "src/checkout/**"`, `features: [checkout]`). Then `assess` gives each feature a P0 to P3 tier and a run cadence, `select --base main` lists the tests a change needs, and `report audit` writes the risk audit. Start with your 5 to 10 most important features.

| Works with no features | Needs features in `features.yaml` |
|---|---|
| `ingest`, `flaky`, `dashboard`, `report flake`, `report monthly` | `assess`, `select`, `report audit`, P0 escalation, the dashboard's feature list |

**3. Leave a repo untouched (optional):** to analyze a repo without adding files or dependencies to it, install globally and keep the config in another folder:

```bash
cd ~ && npm i -g bake-verify         # from outside the repo, so its registry settings don't apply
mkdir -p ~/bake/my-app && cd ~/bake/my-app && bake-verify init
```

Set `project.repoPath` in `~/bake/my-app/bake-verify.config.yaml` to the repo's path, and run every command from that folder.

## Quick start

Needs Node 24.15+ and pnpm. Everything below runs on a synthetic demo project; no real data is involved.

```bash
pnpm install && pnpm build
pnpm demo        # builds .bake-verify/demo-project: a git repo, features.yaml and 60 synthetic test runs
cd .bake-verify/demo-project
alias bake-verify='node ../../dist/cli/index.js'

bake-verify assess                          # risk tiers and cadence per feature
bake-verify ingest results/run-*            # Playwright JSON or allure-results into a local SQLite file
bake-verify flaky                           # flake ranking, categories, fix hints
bake-verify select --base HEAD~1            # which specs this change needs
bake-verify report audit --format pdf       # also: report flake, report monthly; --format md|html|pdf
bake-verify dashboard && open reports/dashboard.html   # the local dashboard
```

PDF output uses Playwright's Chromium or an installed Google Chrome.

## What it looks like

### Terminal

`assess` scores each feature and gives it a tier and a run cadence:

```text
$ bake-verify assess
Feature   Impact  Likelihood  Score  Tier  Cadence                                              Override
--------  ------  ----------  -----  ----  ---------------------------------------------------  ------------------------
checkout  4.50    4.20        18.9   P0    Every PR + post-deploy smoke                         -
admin     2.10    2.00        4.2    P1    PRs that touch the feature (via `select`) + nightly  P3 -> P1 (dataIntegrity)
login     3.95    2.40        9.5    P2    Nightly                                              -
search    2.25    1.80        4.1    P3    Weekly (or before a major release)                   -
```

`flaky` ranks the flaky tests, lists P0 flakes first, and gives a fix hint per failure type:

```text
$ bake-verify flaky
Rank      Status       Tier  Flaky  Rate   Wilson  Category  p95         Test
--------  -----------  ----  -----  -----  ------  --------  ----------  -------------------------------------------------------------------
ESCALATE  investigate  P0    3/60   5.0%   0.017   locator   3.0s        tests/checkout/payment.spec.ts › checkout › pays by card [chromium]
1         quarantine   P1    9/60   15.0%  0.081   timeout   30.0s slow  tests/admin/users.spec.ts › admin › creates a user [chromium]
2         investigate  P1    5/60   8.3%   0.036   network   1.8s        tests/admin/users.spec.ts › admin › deletes a user [chromium]

4 stable tests not shown (--json lists every test).

Fix hints:
  timeout: Find what the test is waiting for and wait on that state (expect(...).toBeVisible(), waitForResponse) instead of raising the timeout.
  locator: Prefer getByRole/getByTestId, check for duplicate elements, wait on state rather than time.
  network: Check the backend or mock behind the failing call; stub unstable third-party calls and wait for the response before asserting.
```

### Dashboard

`bake-verify dashboard` writes one offline page. Below: switching the period, opening a feature's tests, the flaky tests with one test's *Why* and *What to do*, a failing run with its error, and a red stretch on main:

![The bake-verify dashboard on the synthetic demo: period switch, a feature's tests, the flaky tests with one opened, a failing run, a red stretch](https://github.com/earlshy0000/le-baked-and-verified/raw/main/docs/dashboard.gif)

All output above comes from the synthetic demo (`pnpm demo`).

## Commands

| Command | What it does |
|---|---|
| `init` | Writes `bake-verify.config.yaml` and `features.yaml`; inside a git repo the config points at that repo |
| `assess` | Scores each feature on impact × likelihood into P0–P3, with cadence and a safety floor |
| `ingest <reports>` | Stores Playwright JSON or Allure results; re-ingesting is a no-op |
| `flaky` | Ranks flaky tests by Wilson lower bound, categorizes failures, escalates P0 flakes |
| `select --base <ref>` | Maps a git diff to the specs to run; falls back to the full suite when unsure |
| `report audit\|flake\|monthly` | Client-ready reports as Markdown, HTML or PDF |
| `dashboard` | A local dashboard: one offline HTML page with pass rate, flake rate, runs and time to green per period; click a feature or a card for its tests and details |
| `doctor` | Checks Node, git, the database and the local model |

Every command but `init` takes `--config <path>`, so the tool can run against a project anywhere on disk. Every command but `select` takes `--json` for machine-readable output; `select` has `--format files|grep|json` instead.

## Dashboard

`bake-verify dashboard` writes `reports/dashboard.html`: one dark page that works offline, rewritten on every run. Repeat `-c <config>` to put several projects in its sidebar.

- **Cards:** pass rate, flake rate, runs and mean time to green for 7d, 30d, 90d or all, each with a sparkline and the change against the period before.
- **Click a feature** in the sidebar to see its tests: runs, pass rate, flake rate, status (stable, investigate, quarantine or not enough runs) and p95 time.
- **Click a card** for its details: tests by pass rate, the flaky tests, the run list, or each red-to-green stretch on main.
- **Click a test** to open it: *Why* says how often it was flaky or failed and which rule gave its status; *What to do* gives the next step, the fix hint for its failure type, the flaky runs to reproduce and the last error.
- **Click a run** for the tests that failed or were flaky in it, with their attempts and error; **click a red stretch** for the tests that turned main red. Runs ingested in CI (GitHub Actions or GitLab) link to their CI job, and on GitHub to the commit.

All of it comes from the computed numbers; the dashboard never calls the model.

## Optional local AI

With Ollama running locally (default model `qwen3.5:9b-q8_0`) and `llm.enabled: true`:

- `assess --ai` adds a short rationale per feature; `assess --ai --suggest` prints suggested impact ratings for you to review (it never edits `features.yaml`).
- `flaky --ai` adds a category and a likely root cause per flaky test.
- `report audit --ai` adds an executive summary and P0/P1 rationale, each in a box marked "AI-assisted note — reviewed by consultant", and prints a checklist of every AI section to read before sending.

The model never changes a number, score or tier. AI text that mentions a number, rating or tier not in its input is dropped and replaced by the computed text, which is labelled as computed. Every command works with Ollama stopped or `--no-ai`.

## Principles

1. **Deterministic core, AI at the edges.** Scores, tiers, flake rates and test selection are pure functions with unit tests. The LLM only summarizes, classifies and drafts prose, and every AI output is optional and labelled.
2. **Local-first.** Code and test results never leave your machine. Ollama runs on localhost only, and prompts are redacted (emails, tokens, configured domains) first.
3. **Plain files in, plain files out.** Reads Playwright JSON or Allure results and git history; writes JSON, Markdown, HTML and PDF.
4. **Built from real use.** Every feature traces back to a real QA deliverable.

## Documents

1. [Architecture](https://github.com/earlshy0000/le-baked-and-verified/blob/main/docs/02-architecture.md): stack, modules, data model, CLI, config
2. [Business logic](https://github.com/earlshy0000/le-baked-and-verified/blob/main/docs/03-business-logic.md): the exact rules for risk scoring, flakiness, change mapping and reports
3. [Ollama integration](https://github.com/earlshy0000/le-baked-and-verified/blob/main/docs/04-ollama-integration.md): provider design, prompts, structured output, fallbacks, evals
4. [Roadmap](https://github.com/earlshy0000/le-baked-and-verified/blob/main/docs/05-roadmap.md) and [decisions](https://github.com/earlshy0000/le-baked-and-verified/blob/main/docs/decisions.md)
5. [AGENTS.md](https://github.com/earlshy0000/le-baked-and-verified/blob/main/AGENTS.md): working rules for building this with an AI coding assistant

## Development

```bash
pnpm lint && pnpm typecheck && pnpm test   # CI needs no Ollama: tests use a fake provider
OLLAMA_IT=1 pnpm test:it                    # optional, against local Ollama
pnpm eval --task risk.rationale             # model evals; results in docs/model-evals.md
vhs docs/demo.tape                          # re-records docs/demo.gif (needs vhs)
```

## Support

If Baked & Verified saves you time, you can buy me a coffee:

<a href="https://www.buymeacoffee.com/earlyshy"><img src="https://img.buymeacoffee.com/button-api/?text=Buy%20me%20a%20coffee&emoji=%E2%98%95&slug=earlyshy&button_colour=5F7FFF&font_colour=ffffff&font_family=Lato&outline_colour=000000&coffee_colour=FFDD00" alt="Buy me a coffee" /></a>

## License

[MIT](https://github.com/earlshy0000/le-baked-and-verified/blob/main/LICENSE)
