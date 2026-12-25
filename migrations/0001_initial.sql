-- 0001: initial schema from docs/02-architecture.md §6. Applied in a transaction by src/adapters/db.ts.
-- Do not add BEGIN/COMMIT here.

CREATE TABLE feature (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, json TEXT NOT NULL      -- full feature def
);

CREATE TABLE risk_assessment (
  id INTEGER PRIMARY KEY, feature_id TEXT REFERENCES feature(id),
  assessed_at TEXT NOT NULL, impact REAL, likelihood REAL, score REAL,
  tier TEXT CHECK (tier IN ('P0','P1','P2','P3')), cadence TEXT,
  inputs_json TEXT NOT NULL, ai_notes TEXT                         -- ai_notes nullable, labeled
);

CREATE TABLE test_case (
  id TEXT PRIMARY KEY,                     -- hash(file + titlePath + project)
  file TEXT NOT NULL, title_path TEXT NOT NULL, project TEXT, tags TEXT
);

CREATE TABLE test_run (
  id TEXT PRIMARY KEY,                     -- CI run id or hash of report file
  source TEXT CHECK (source IN ('playwright-json','allure')),
  commit_sha TEXT, branch TEXT, started_at TEXT, ci_url TEXT
);

CREATE TABLE test_result (
  run_id TEXT REFERENCES test_run(id), test_id TEXT REFERENCES test_case(id),
  attempt INTEGER NOT NULL,                -- 0 = first try, 1+ = retries
  status TEXT CHECK (status IN ('passed','failed','timedOut','skipped','interrupted')),
  duration_ms INTEGER, error_message TEXT, error_stack TEXT,
  PRIMARY KEY (run_id, test_id, attempt)
);

CREATE TABLE llm_cache (
  key TEXT PRIMARY KEY, task TEXT, model TEXT, prompt_version TEXT,
  output_json TEXT, created_at TEXT
);

CREATE INDEX test_result_test_id ON test_result(test_id);
CREATE INDEX test_run_commit_sha ON test_run(commit_sha);
CREATE INDEX risk_assessment_feature_assessed ON risk_assessment(feature_id, assessed_at);
