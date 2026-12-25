# Allure fixtures

Synthetic only: no client data. Used by `test/adapters/allure.test.ts`.

## basic/ (generated)

- Produced by `allure-playwright` **3.16.0** with `@playwright/test` **1.66.1** on Node 24.24.0,
  from the specs in `examples/playwright-fixture-project/` (the same run setup as
  `test/fixtures/playwright/basic.json`), with the reporter line changed to
  `reporter: [['json', { outputFile: 'results.json' }], ['allure-playwright']]` and
  `package.json` `name` set to `demo`. Command: `npx playwright test`, no browsers.
- Only the 26 `*-result.json` files are kept: one per attempt (16 tests across 2 projects, plus
  retries). The 16 `*-attachment.md` files (Playwright error context) were left out.
- Scrubbed after the run, nothing else edited:
  - label `host` (the machine's hostname) → `demo-host`;
  - label `thread` (process id and worker) → `demo-thread`;
  - the run folder's absolute path → `/work/demo`.
- The `package` label and the `titlePath` array start with the `package.json` name, which in a
  real repo is the project's name; here it is `demo`.

What allure-playwright 3.16.0 writes, checked in its source and in this run:

- **Retries:** one result file per attempt. Retries share a `historyId` (`md5(fullName)` +
  `md5(parameters)`; the `Retry` parameter is marked `excluded`), and each project has its own.
- **Timeouts:** `timedOut` is written as `broken` (`statusToAllureStats`).
- **`test.fail()`:** "rejects an empty query" fails as expected, and Allure writes it as
  `status: "passed"`, with the failure still in `statusDetails`. Allure maps an attempt that
  matches Playwright's `expectedStatus` to `passed`, so it agrees with Playwright's outcome.
- **Cleaning:** the reporter does **not** clean `allure-results` between runs. A second
  `npx playwright test` in the same folder took it from 26 to 52 result files.

## Hand-made (not allure-playwright output)

Written by hand in the result file shape:

- `handmade-edge/`: three attempts that start at the same time (ordered by `stop`, then file
  name), a `broken` attempt, an `unknown` status with no `stop`, one test whose files have two
  different `historyId`s, and two tests that share one `historyId`.
- `handmade-several-runs/`: one test whose two attempts (retry 0 and `Retry=1`) start 2 hours
  apart, as when `allure-results` was not cleaned between runs.
- `handmade-repeat-each/`: one test with two first attempts (no `Retry` parameter) 5 seconds
  apart, as from back-to-back runs or `--repeat-each`.
- `handmade-odd-titles/`: a describe containing ` > `, a describe and a test title containing
  ` › `, and a tag-only title `@smoke`. Its twin `../playwright/handmade-odd-titles.json` holds
  the same tests, and the test checks that both adapters give the same ids.

Hand-made results follow allure-playwright 3.16.0: a `titlePath` array (package name, file
parts, describes), a `titlePath` label, and a `Retry=N` parameter on retries only.
