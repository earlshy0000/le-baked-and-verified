import type { Tier } from '../risk/types.js';
import type { AttemptStatus } from './outcome.js';

/** The `flaky:` block of bake-verify.config.yaml. */
export type FlakyConfig = {
  windowDays: number;
  minRuns: number;
  investigateRate: number;
  quarantineRate: number;
};

// Core's own input shapes; ingest maps the DB rows (02 §6) onto them.
export type RunInput = {
  id: string;
  commitSha: string;
  startedAt: string | null;
  /** The CI branch, when the report has one (mean time to green on main, 03 §4.3). */
  branch?: string | null;
  /** The CI job, when ingest ran in CI (GitHub Actions, GitLab). */
  ciUrl?: string | null;
};
export type TestInput = {
  id: string;
  file: string;
  titlePath: string[];
  project: string;
  /** Tier of the test's feature, when it maps to one (features.yaml). */
  tier?: Tier;
};
export type AttemptInput = {
  runId: string;
  testId: string;
  attempt: number;
  status: AttemptStatus;
  /** What the test expected in this run (test.fail() → failed); stored per result (decisions.md). */
  expectedStatus: AttemptStatus;
  durationMs: number | null;
  errorMessage: string | null;
};
export type FlakyInput = { runs: RunInput[]; tests: TestInput[]; attempts: AttemptInput[] };
