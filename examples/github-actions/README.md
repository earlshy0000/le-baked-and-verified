# Example: GitHub Actions with `bake-verify select`

`playwright-select.yml` runs, on a pull request, only the specs the change needs (03 §3); on a push to `main` and every night it runs the whole suite. Copy it to `.github/workflows/` in the Playwright project.

## Steps of the pull-request job

1. Checkout with `fetch-depth: 0`. `select` diffs against the merge base with the base branch; a shallow clone has no merge base, so select runs everything.
2. `npm ci` and `npx playwright install --with-deps`.
3. **Select specs.** `bake-verify select --base origin/<base branch>` writes the spec list to `specs.txt`. The job summary lists the specs and the reasons (`--format json`).
   - Everything should run (a lockfile, `playwright.config.*`, CI file or tsconfig changed; more than 60% selected; git failed): the list is empty.
   - `select` fails (for example a broken `bake-verify.config.yaml`): a warning annotation, an empty list, so the PR is still tested.
4. **Run Playwright** with the listed specs. An empty list means no file arguments, and Playwright runs the whole suite.

The commented `--grep` line is the tag-based variant (`--format grep`). It prints `.*`, which matches everything, when a selected spec belongs to no tagged feature.

## Installing bake-verify in the project

bake-verify is not on npm yet, so the workflow expects it as a devDependency of the test project. `npx bake-verify` then uses that copy. Two ways:

- **A packed tarball.** In this repo, run `pnpm build && pnpm pack`. Copy `bake-verify-<version>.tgz` into the test project (for example `vendor/`) and run `npm i -D ./vendor/bake-verify-<version>.tgz`.
- **A git URL.** `npm i -D git+https://github.com/<owner>/<repo>.git#<tag>`. A private repo needs a read token in CI.

## Notes

- Playwright treats each file argument as a regular expression on the path. Plain spec paths work; a path with regex characters such as `(` or `+` may match more files than intended, never fewer.
- `bake-verify select` needs `bake-verify.config.yaml` (with `select.mappings`) and `features.yaml` in the project. Check the setup with `npx bake-verify doctor`.
