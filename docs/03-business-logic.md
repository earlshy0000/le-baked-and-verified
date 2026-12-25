# 03 — Business Logic

Everything here lives in `src/core/` as **pure functions**: same input, same output, no I/O, no LLM. Each rule below needs unit tests with the worked examples as fixtures.

---

## 1. Risk scoring (`bake-verify assess`)

### 1.1 Impact (1–5)

Each feature has five impact dimensions, rated 1–5 by the consultant with the client:

| Dimension | 1 | 3 | 5 |
|---|---|---|---|
| revenue | No revenue path | Indirect (upsell, retention) | Direct money flow (checkout, payment, billing) |
| usersAffected | Admin or rare path | A segment of users | Every user / the main journey |
| dataIntegrity | Read-only | Writes non-critical data | Writes money, orders, identity or records |
| regulatory | None | Internal policy | Legal or compliance exposure (privacy, financial, health) |
| reputation | Invisible | Annoying | Public, social-media-visible failure |

```
impact = Σ (impactWeights[d] × rating[d])       // weights sum to 1 → result in [1, 5]
```

### 1.2 Likelihood (1–5)

Four signals, each normalized to 1–5:

| Signal | Source | Normalization |
|---|---|---|
| churn | `git log --since=<churnWindowDays> --numstat` on files matching the feature's mapping globs; lines added + deleted (renames count their real diff, binary files count 0) | Rank features by churn with percent rank `(r − 1) / (n − 1)`, where `r` is the highest rank among tied values (ties take the upper bucket), and map: ≤20th → 1, ≤40th → 2, ≤60th → 3, ≤80th → 4, >80th → 5. Any feature with 0 lines gets 1 whatever its rank (so all-zero → all 1). A single ranked feature gets 1. Features with no mapping globs get 1 and are left out of the ranking (§1.6). Examples: [100, 100, 100, 100, 0] → [5, 5, 5, 5, 1]; [0, 0, 0, 50] → [1, 1, 1, 5] |
| defectHistory | `defectsLast90d` in features.yaml | 0 → 1, 1 → 2, 2 → 3, 3–4 → 4, ≥5 → 5 |
| complexity | `complexity` in features.yaml (1–5) | used as is |
| coverageGap | Does the feature have matching tests, and do they pass? | No feature-level or per-path test glob matches a test file → 5. Matching feature-level tests cover every path → 1. Otherwise, using per-path tests (`paths: [{ path, tests }]`): every path has a matching test → 1; some path has none → 3. Pass status is not used until results ingest (v0.2) |

```
likelihood = Σ (likelihoodWeights[s] × normalized[s])   // in [1, 5]
```

### 1.3 Score and tier

```
score = impact × likelihood                       // in [1, 25], round to 1 decimal

tier =  score >= tierThresholds.p0 (16) → P0
        score >= tierThresholds.p1 (10) → P1
        score >= tierThresholds.p2 (5)  → P2
        otherwise                       → P3
```

**Override (safety floor):** if any impact dimension is **at or above** `floorP1IfImpact` (default 5) **and** that dimension is `revenue`, `dataIntegrity` or `regulatory`, the tier is **at least P1**, whatever the likelihood. Rationale: a stable checkout is still critical, and low likelihood must not hide high impact.

Record every override in `inputs_json.overrides[]` so the report can explain it. An override is recorded only when the floor raises the tier (P2/P3 → P1), listing every dimension that triggered it.

Tiers use the unrounded score (with a 1e-9 tolerance for float noise only): 9.96 is P2 even though it displays as "10.0".

### 1.4 Cadence

| Tier | When it runs | Failure policy |
|---|---|---|
| P0 | Every PR + post-deploy smoke | Blocks merge and deploy |
| P1 | PRs that touch the feature (via `select`) + nightly | Blocks merge when selected |
| P2 | Nightly | Ticket created, no block |
| P3 | Weekly (or before a major release) | Reviewed weekly |

### 1.5 Worked example

Checkout: impact ratings {revenue 5, users 5, data 4, regulatory 3, reputation 5}

```
impact = 0.30·5 + 0.25·5 + 0.20·4 + 0.15·3 + 0.10·5 = 1.5+1.25+0.8+0.45+0.5 = 4.5
```

Likelihood signals: churn 4 (300 lines, ranked 3rd of 4 features with globs → percent rank 2/3), defects (3 → 4), complexity 4, coverageGap 3 (one path has tests, one has none)

```
likelihood = 0.35·4 + 0.30·4 + 0.20·4 + 0.15·3 = 1.4+1.2+0.8+0.45 = 3.85
score = 4.5 × 3.85 = 17.3  → P0
```

Profile edit: impact = 0.3·1+0.25·2+0.2·3+0.15·2+0.1·2 = 1.9.
Likelihood signals: churn 1 (0 lines), defects (1 → 2), complexity 1, coverageGap 3 (one of two paths has a matching test).

```
likelihood = 0.35·1 + 0.30·2 + 0.20·1 + 0.15·3 = 0.35+0.6+0.2+0.45 = 1.6
score = 1.9 × 1.6 = 3.04 → displays 3.0 → P3
```

Edge case: payment-webhook, impact {revenue 5, usersAffected 1, dataIntegrity 4, regulatory 1, reputation 3}.
Likelihood signals: churn 1 (0 lines), defects (0 → 1), complexity 2, coverageGap 1 (feature-level tests match).

```
impact     = 0.30·5 + 0.25·1 + 0.20·4 + 0.15·1 + 0.10·3 = 1.5+0.25+0.8+0.15+0.3 = 3.0
likelihood = 0.35·1 + 0.30·1 + 0.20·2 + 0.15·1 = 0.35+0.3+0.4+0.15 = 1.2
score = 3.0 × 1.2 = 3.6 → P3
```

But revenue 5 ≥ `floorP1IfImpact`, so the **override lifts it to P1** and records `{ rule: floorP1IfImpact, dimensions: [revenue], from: P3, to: P1 }`.

### 1.6 Validation rules
- Weights must sum to 1.0 (±0.001); otherwise the config fails to load.
- Ratings must be integers 1–5.
- Unknown feature ids in mappings cause a config error.
- A feature with no mapping globs gets churn = 1 and a warning ("churn unknown").

---

## 2. Flakiness (`bake-verify ingest` + `bake-verify flaky`)

### 2.1 Ingest: normalizing results

**Playwright JSON reporter** (`reporter: [['json', { outputFile: 'results.json' }]]`):
- Walk `suites[] → specs[] → tests[] → results[]` recursively (suites nest).
- One `test_case` per (file, titlePath, projectName).
- One `test_result` per entry in `results[]`, using `retry` as the attempt number.
- Playwright's per-test `status` is `expected | unexpected | flaky | skipped`. Keep the raw per-attempt `status` (`passed | failed | timedOut | skipped | interrupted`) in the DB and compute flakiness from it yourself.
- Commit SHA: from `--commit` on the CLI, else env (`GITHUB_SHA`, `CI_COMMIT_SHA`), else `metadata` in the report if present, else `unknown`.

**Allure** (`allure-results/*-result.json`):
- `historyId` → test id, `status` → mapped (`broken` → failed), `statusDetails.message/trace` → error.
- Allure stores retries as separate result files with the same `historyId`. Order them by `start` to assign attempt numbers.

Ingest must be **idempotent**: re-ingesting the same file does nothing (the run id is a hash of the file contents).

### 2.2 Flaky signal per test

Within the window (`flaky.windowDays`), for each test:

- **Retry flake:** in a single run, at least one attempt failed and a later attempt passed.
- **Commit flake:** across different runs on the **same commit SHA**, the test both passed (final attempt) and failed (final attempt).
- A run counts as **flaky** if either is true for that run, or if it belongs to a commit-flake group.

```
runs        = number of runs where the test executed (not skipped)
flakyRuns   = number of those runs marked flaky
flakeRate   = flakyRuns / runs
```

Tests with `runs < flaky.minRuns` are reported as **"insufficient data"**, not ranked.

### 2.3 Ranking: Wilson lower bound

Raw rates mislead with small samples (1/2 = 50%). Rank by the lower bound of the Wilson score interval (z = 1.96):

```ts
export function wilsonLower(k: number, n: number, z = 1.96): number {
  if (n === 0) return 0;
  const p = k / n;
  const denom = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return (centre - margin) / denom;
}
```

### 2.4 Status per test

| Condition | Status | Action in report |
|---|---|---|
| runs < minRuns | `insufficient-data` | List separately |
| flakeRate < investigateRate (2%) | `stable` | – |
| investigateRate ≤ flakeRate < quarantineRate | `investigate` | Ticket with category + evidence |
| flakeRate ≥ quarantineRate (10%) | `quarantine` | Recommend `test.fixme` / a tag-based quarantine project, plus a fix ticket |
| Test is in a **P0** feature and status ≥ investigate | escalate | Always top of the report: flaky P0s erode trust in the gate |

### 2.5 Failure categories (rule-based first)

Apply regexes to `error_message` (first match wins):

| Category | Pattern examples |
|---|---|
| `timeout` | `Timeout \d+ms exceeded`, `timedOut` status |
| `locator` | `strict mode violation`, `waiting for locator`, `element is not attached`, `not visible`, `intercepts pointer events` |
| `assertion` | `expect\(`, `toHaveText`, `toBe\(`, `Expected:`, `Received:` |
| `network` | `net::ERR_`, `ECONNREFUSED`, `ECONNRESET`, `socket hang up`, `5\d\d` in response assertions |
| `navigation` | `page.goto`, `navigation`, `frame was detached` |
| `test-data` | `already exists`, `duplicate key`, `409` |
| `environment` | `browserType.launch`, `Target page, context or browser has been closed` |
| `unknown` | none matched → candidate for AI categorization |

Each category maps to a standard fix hint (for example `locator` → "prefer `getByRole`/`getByTestId`, check for duplicate elements, wait on state rather than time").

### 2.6 Duration signal
Also compute p50/p95 duration per test. Flag a test as **slow** when p95 > 3× the suite median p95. Slow plus a `timeout` category is a strong flake predictor; mention it in the report.

---

## 3. Change-based selection (`bake-verify select`)

### 3.1 Inputs
- `git diff --name-only <base>...<head>`
- `select.mappings` (source globs → features)
- Import graph of the test project (spec → page objects/helpers it imports, transitively)
- Feature tiers from `assess`, computed when select runs (nothing is stored; decisions.md "Selection")

### 3.2 Algorithm

```
changed = diff files

selectedFeatures = ∅
unknownChange = false
for f in changed:
    if f is a spec file            → select that spec directly
    elif f looks like a spec but is gone → skip it (a deleted spec)
    elif f is under testDir and a spec imports it
                                   → select every spec that imports f (transitively, via import graph)
    elif f matches a mapping glob  → add mapped features
    else                           → unknownChange = true   (includes a testDir file no spec imports)

if a non-spec file under testDir changed:
    select every spec that has a local import the graph could not resolve
    (it may point at the changed file; packages that are not installed do not count)

for feature in selectedFeatures: add its spec globs
always add specs of features in tiers listed in select.alwaysInclude (P0)
if unknownChange: add specs of every feature at tier ≤ fallbackOnUnknown (P0+P1)

output: de-duplicated spec list, sorted by tier then file
```

### 3.3 Output formats
- `--format files`: newline-separated spec paths → `npx playwright test $(bake-verify select ...)`
- `--format grep`: a tag regex like `@checkout|@login` → `npx playwright test --grep "<regex>"`
- `--format json`: `{ specs, features, reasons: { spec: [why] } }` for logs and PR comments

### 3.4 Safety rules
- If the diff is empty or git fails → **run everything** (fail safe, not fail open).
- If more than 60% of all specs are selected → just run everything (simpler, avoids partial-run confusion).
- Changes to `playwright.config.*`, `package.json`, lockfiles or CI files → run everything. So do `tsconfig*.json` (it changes how imports resolve), `bake-verify.config.yaml` and the `features.yaml` it names (they change mappings and tiers). The exact list is in decisions.md "Selection".

---

## 4. Reports (`bake-verify report`)

### 4.1 Audit report sections
1. Executive summary (5 bullets max): top risks, coverage %, recommended first 2 weeks
2. Risk matrix: impact × likelihood grid with features plotted, coloured by tier
3. Tier table: feature, score, tier, cadence, override notes
4. Coverage gaps: P0/P1 features with coverageGap ≥ 3
5. Existing suite health (if results exist): pass rate, flake ranking top 10, slow tests
6. Recommended plan: P0 automation order, CI wiring, quick wins
7. Method appendix: weights, thresholds, definitions

Section 5 covers the last flaky.windowDays: the pass rate over the runs in the window, the flake report's summary, the top 10 flaky tests (escalated P0 tests first, then the ranking) and the slow tests. With nothing ingested the section is left out and the later sections move up a number; the audit never prints a placeholder.

### 4.2 Monthly report sections
1. Summary: runs, pass rate, flake rate trend vs last month
2. New, fixed and still-flaky tests
3. Escalations: flaky or failing P0
4. Coverage added this month (new specs by tier)
5. Next month's focus

How each part is counted (decisions.md "Monthly report"):
- **Month:** `--month YYYY-MM`, default the last complete calendar month; bounds at local midnight. "Last month" is the calendar month before. A running month is allowed and marked "to date".
- **Comparison:** each summary number as this month / last month / change; rate changes in percentage points; n/a when last month has no runs.
- **Flaky in a month:** investigate or quarantine when §2.4 is run on that month's runs alone. New: flaky now, stable or absent last month. Fixed: flaky last month, stable now (so at least minRuns runs). Still flaky: both. Flaky last month with fewer than minRuns runs now: "not enough runs", never fixed.
- **Pass rate (§4.3):** final attempt = the highest; passed = it ended as expected (a `test.fail()` test that fails passes); skipped and interrupted are not executed; a run with nothing executed is left out of the average.
- **Mean time to green (§4.3):** main = branch `main` or `master`. A run is red when an executed test's final attempt did not pass. An episode runs from the first red run after a green one to the next green run; the mean is over episodes that end in the month. One still open at the month's end is shown as "main is red since". No run with a branch: n/a.
- **Coverage added:** spec files (select.testMatch, else Playwright's default) added in git during the month, renames excluded, by the highest tier of the features whose test globs match (unmapped: "no feature").
- **Escalations:** P0 tests flaky this month, plus P0 tests whose final attempt failed in their last run of the month.
- **Focus:** up to 5 items from the numbers: escalations, quarantine-level tests, still-flaky tests, then P0/P1 coverage gaps; none: "No open items: keep the cadence."

### 4.2a Flake report sections (`report flake`)
Nothing new: the sections collect what §2.2–2.6 compute.
1. Summary: window, tests analysed (and how many have too few runs), suite flake rate (§4.3), counts per status, escalations
2. Escalations: P0 tests at investigate or above, always first (§2.4)
3. Ranking: quarantine and investigate tests by Wilson lower bound, each with its §2.4 action
4. Categories: tests per main category of the shown tests, with the fix hints (§2.5)
5. Slow tests: p95 > 3 × the suite median p95, marking slow + timeout (§2.6)
6. Insufficient data: tests with fewer than minRuns runs (§2.4)
7. Method: Wilson, thresholds, minRuns, window, the slow rule, the flake-rate definition, data notes

### 4.3 Metrics definitions (put these in the appendix)

| Metric | Definition |
|---|---|
| Pass rate | final-attempt passed / executed, per run, averaged over runs |
| Flake rate (suite) | Σ flakyRuns / Σ runs across all tests |
| Coverage (by tier) | features in tier with coverageGap = 1 / features in tier |
| Mean time to green | mean time from first failing run to next all-green run on main |

### 4.4 AI content in reports
Any AI-generated text (narrative summary, root-cause hints) sits in a visibly marked box: *"AI-assisted note — reviewed by consultant"*. Never ship a report where an AI paragraph hasn't been read by you. The `report` command prints a checklist of AI sections to review.

### 4.5 Dashboard cards (`dashboard`, v1.1)
Four cards per project, for 7d, 30d, 90d and all. A period is rolling and ends at the time the page is written; "all" starts at the first run.

| Card | Value (03 §4.3 definitions) | Better when |
|---|---|---|
| Pass rate | as in the monthly report | higher |
| Flake rate | suite flake rate over tests with at least minRuns runs, as in the flake and monthly reports | lower |
| Runs | runs started in the period | not judged |
| Mean time to green | main/master episodes ending in the period, as in the monthly report | lower |

- **Change:** against the period of the same length just before. Pass and flake rate in points, runs as a count, time to green in hours. n/a when either value is n/a or the previous period has no runs. "All" has no previous period.
- **Sparkline:** the period split into equal buckets: one per day for 7d/30d/90d; for "all" one per day up to 90 buckets. A bucket with nothing to show is a gap. The flake-rate sparkline counts every test in the bucket (a day has too few runs for minRuns), so it shows the trend; the card number is the report definition.
- **Details (Earl, 2026-12-25):** a feature in the sidebar opens the period's tests whose file matches its test globs; Pass rate opens all tests, lowest pass rate first; Flake rate the tests flaky at least once; Runs the runs, newest first (at most 50, with the total); Mean time to green each red-to-green stretch on main ending in the period, plus main still red. One panel at a time; a second click closes it.
- **Per test:** runs and passed count final attempts (skipped left out). *Why* gives the flaky count (retry and commit flakes, §2.2), the §2.4 rule and the resulting status, P0 escalation, real failures (final attempt failed and no passing run on the same commit), the main failure type (§2.5) and slowness (§2.6). *What to do*: quarantine → keep it out of blocking checks and fix it; investigate → look into it before the quarantine rate; flaky but stable → keep an eye on it; the §2.5 fix hint; real failures → look at the failing runs; otherwise nothing to do. Also the newest 5 flaky runs and the newest flaky run's error (400 characters at most).
- **Per run and red stretch:** a run opens its failed and flaky tests (Playwright's outcome of all attempts, failed first), with the attempt count and the first error; a fully green run says all passed. A red stretch opens the tests that failed in the run that turned main red.

---

## 5. Test plan for the core

| Module | Must-have tests |
|---|---|
| risk/score | Worked examples in §1.5; weights not summing to 1 → error; override lifts to P1 and is recorded |
| risk/likelihood | Percentile churn mapping incl. ties and all-zero; defect buckets |
| flaky/detect | Retry flake; commit flake across runs; skipped attempts ignored; minRuns gating |
| flaky/rank | Wilson values for (0,10), (1,2), (5,100), (50,100) against known values |
| flaky/categorize | One fixture per category + unknown |
| select | Spec changed; page object changed (transitive); mapped source; unknown → fallback; config file → all; >60% → all; empty diff → all |
| dashboard | Cards for 7d vs the 7 days before (pass rate, flake rate, runs, time to green); sparkline gaps; no previous runs → n/a; no branch → n/a; no runs |
| adapters | Real Playwright JSON fixture with nested suites + retries; Allure fixture with broken + retries; idempotent re-ingest |
