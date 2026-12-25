# Model evals

Results of `pnpm eval` (04 §9) on the labeled cases in `test/evals/`. Re-run when a prompt version or the model changes, and add the new block on top. Times are on a MacBook Pro with Ollama 0.40.23, `num_ctx` 8192, warm model.

## 2026-12-25

### report.summary v2, qwen3.5:9b-q8_0 (2026-12-25)

| Measure | Result |
|---|---|
| accuracy | 10/10 (100%) |
| schema-valid, first try / after repair | 10/10 / 10/10 |
| latency p50 / p95 | 7677 ms / 8493 ms |
| "unknown" | 0/10 (0%) |

Misses: none.

With the plain coverage line and the P2/P3 "critical" check in grounding.

### risk.rationale v2, qwen3.5:9b-q8_0 (2026-12-25)

| Measure | Result |
|---|---|
| accuracy | 10/11 (91%) |
| schema-valid, first try / after repair | 11/11 / 11/11 |
| latency p50 / p95 | 11269 ms / 15734 ms |
| "unknown" | 0/11 (0%) |

Misses:
- case 3: expected grounded, got ungrounded

First run with v2, before the pre-floor tier rule: 9/11; case 11 (audit-log, floor from P2) was dropped for "tier P2 is not the computed tier P1" after correctly saying the score alone gives P2. Case 3 (login) names "profile", another case's feature id, in the sense of a user profile; v1 passed it on 2026-12-24, so it is the model's wording, not the floor change.

## 2026-12-24

### risk.suggest-impact v1, qwen3.5:9b-q8_0 (2026-12-24)

Scored on "schema-valid" only (decisions.md "risk.suggest-impact", A9): the ratings are a judgement call.

| Measure | Result |
|---|---|
| accuracy | 10/10 (100%) |
| schema-valid, first try / after repair | 10/10 / 10/10 |
| latency p50 / p95 | 22009 ms / 27450 ms |
| "unknown" | 0/10 (0%) |

Misses: none.

### Re-run with the k/n and dimension-value grounding rules (2026-12-24)

| Task | grounded | schema-valid first try | latency p50 / p95 |
|---|---|---|---|
| risk.rationale v1 | 10/10 | 10/10 | 10727 ms / 11885 ms |
| report.summary v1 | 10/10 | 10/10 | 8220 ms / 11708 ms |

### report.summary v1, qwen3.5:9b-q8_0 (2026-12-24)

Scored on "schema-valid and grounded" (decisions.md "report.summary", A9): a case is `grounded` when every bullet passes `groundSummary()`.

| Measure | Result |
|---|---|
| accuracy | 10/10 (100%) |
| schema-valid, first try / after repair | 10/10 / 10/10 |
| latency p50 / p95 | 9864 ms / 17728 ms |
| "unknown" | 0/10 (0%) |

Misses: none.

### risk.rationale v1, qwen3.5:9b-q8_0 (2026-12-24)

Scored on "schema-valid and grounded" (decisions.md "risk.rationale", A9): the expected label of every case is `grounded`.

| Measure | Result |
|---|---|
| accuracy | 10/10 (100%) |
| schema-valid, first try / after repair | 10/10 / 10/10 |
| latency p50 / p95 | 11170 ms / 12392 ms |
| "unknown" | 0/10 (0%) |

Misses: none.

## 2026-12-23

### flaky.categorize v1, qwen3.5:9b-q8_0 (2026-12-23)

| Measure | Result |
|---|---|
| accuracy | 28/30 (93%) |
| schema-valid, first try / after repair | 30/30 / 30/30 |
| latency p50 / p95 | 1745 ms / 1923 ms |
| "unknown" | 2/30 (7%) |

Misses:
- case 3: expected timeout, got locator
- case 22: expected test-data, got assertion

Notes: case 3 (a click that timed out on a disabled button) is a borderline label: the call log says "waiting for" a locator. Case 22 ("Username ... is already taken" in a toHaveText) is one of the six cases where the rules also say assertion.

### flaky.root-cause v2, qwen3.5:9b-q8_0 (2026-12-23)

| Measure | Result |
|---|---|
| accuracy | 25/30 (83%) |
| schema-valid, first try / after repair | 30/30 / 30/30 |
| latency p50 / p95 | 10870 ms / 12546 ms |
| "unknown" | 1/30 (3%) |

Misses:
- case 7: expected unstable-locator, got race-condition
- case 12: expected test-data-collision, got race-condition
- case 21: expected animation-or-timing, got unstable-locator
- case 28: expected app-bug, got environment
- case 29: expected app-bug, got race-condition

Notes: three of the five misses are race-condition guesses on cases whose evidence is in the source or a note (case 7 a stale element handle, case 12 workers sharing one admin account, case 29 a product repeated across API pages). Case 21 (a click on a drawer still sliding in) went to unstable-locator, case 28 (a UTC date bug) to environment. Total run: 57 s for categorize, 321 s for root-cause.
