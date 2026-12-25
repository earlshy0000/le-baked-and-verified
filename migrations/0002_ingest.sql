-- 0002: what ingest needs (decisions.md "Expected status per result", "Test case tags").
-- Applied in a transaction by src/adapters/db.ts. Do not add BEGIN/COMMIT here.

-- What the test expected in that run (test.fail() → failed). Per result, not per test case,
-- because it can change between runs.
ALTER TABLE test_result ADD COLUMN expected_status TEXT NOT NULL DEFAULT 'passed'
  CHECK (expected_status IN ('passed','failed','timedOut','skipped','interrupted'));

-- Annotations as a JSON array, like tags and title_path; both come from the newest run by
-- started_at, recorded in meta_started_at.
ALTER TABLE test_case ADD COLUMN annotations TEXT NOT NULL DEFAULT '[]';
ALTER TABLE test_case ADD COLUMN meta_started_at TEXT;

CREATE INDEX test_run_started_at ON test_run(started_at);
