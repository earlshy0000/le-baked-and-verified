# Playwright JSON fixtures

Synthetic only: no client data. Used by `test/adapters/playwright-json.test.ts`.

## basic.json (generated)

- Produced by `@playwright/test` **1.66.1** on Node 24.24.0, from the specs in
  `examples/playwright-fixture-project/` (testDir `./tests`, `retries: 2`, two browser-less
  projects `desktop` and `mobile`, `captureGitInfo: { commit: true }`).
- Run in a throwaway folder that was a git repo with one synthetic commit
  (author `Demo <demo@example.com>`, 2026-01-01T00:00:00Z), so `config.metadata.gitCommit`
  holds hash `62ea47447b312c6bd5fe44c84a54617f79fa7321` and branch `main`.
- Command: `npx playwright test` (no browsers installed or used).
- Scrubbed after the run, nothing else edited:
  - `config.argv` replaced with `["node", "playwright", "test"]` (it held local Node and tool paths);
  - the run folder's absolute path replaced with `/work/demo` everywhere.
- Do not reformat: the run id is a hash of the file bytes. `test/fixtures/` is in `.prettierignore`.

To regenerate: copy the example project to an empty folder, `git init` and commit as above,
`npm install @playwright/test@1.66.1`, `npx playwright test`, then apply the same scrub.

## Hand-made (not Playwright output)

Written by hand in the reporter's shape, because a real run cannot produce these reliably.
Each test's `status` is what `computeTestCaseOutcome` in 1.66.1 returns for its attempts.

- `handmade-interrupted.json`: interrupted attempts (after a failure, on the only attempt) and a
  skipped attempt on a test that expected to pass (Playwright's "did not run").
- `handmade-repeat-each.json`: what `--repeat-each 2` writes: two tests for the same project under
  one spec, both with `retry: 0`, which clash on the (run, test, attempt) primary key.
- `handmade-repeat-each-not-run.json`: the same, but both repeats never ran (`results: []`, as
  after `--max-failures`), so only the duplicate test id shows the clash.
- `handmade-odd-titles.json`: titles containing ` > ` and ` › ` and a tag-only title; the twin
  of `../allure/handmade-odd-titles/`.
- `handmade-negative-duration.json`: an attempt with `duration: -1`. Not seen in a real 1.66.1
  report; it checks that one odd attempt does not reject the whole run.
