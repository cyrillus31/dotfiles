CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY, schema TEXT DEFAULT 'mr_review_v1', project TEXT NOT NULL,
  subject TEXT NOT NULL, round INTEGER NOT NULL, level TEXT NOT NULL CHECK(level IN ('low','medium','high')),
  started_at TEXT DEFAULT CURRENT_TIMESTAMP, finished_at TEXT, focus TEXT, focus_count INTEGER,
  scope TEXT NOT NULL, issue_key TEXT, mr_iid INTEGER, diff_version_id INTEGER, base_sha TEXT, head_sha TEXT,
  target_sha TEXT, merged_tree TEXT, tested_sha TEXT, pipeline_id INTEGER, local_diff_hash TEXT,
  files_changed INTEGER, additions INTEGER, deletions INTEGER, rules_revision TEXT NOT NULL, skill_version TEXT,
  prior_findings_seen INTEGER CHECK(prior_findings_seen IN (0,1)),
  features TEXT CHECK(features IS NULL OR json_valid(features)),
  worker_budget TEXT CHECK(worker_budget IS NULL OR json_valid(worker_budget)),
  status TEXT DEFAULT 'running' CHECK(status IN ('running','complete','partial','failed')),
  stale INTEGER CHECK(stale IN (0,1)), coverage TEXT, gaps TEXT, uncovered_areas TEXT,
  UNIQUE(project,subject,round)
) STRICT;

CREATE TABLE IF NOT EXISTS workflow (
  run_id TEXT PRIMARY KEY REFERENCES runs,
  mode TEXT NOT NULL CHECK(mode IN ('standard','blind')),
  phase TEXT NOT NULL DEFAULT 'plan',
  models TEXT, considered TEXT, applied TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS passes (
  run_id TEXT REFERENCES runs, pass_id TEXT, started_at TEXT DEFAULT CURRENT_TIMESTAMP,
  role TEXT NOT NULL CHECK(role IN ('coordinator','finder','verifier','correction')),
  context_mode TEXT, discovery_wave TEXT,
  assignment TEXT NOT NULL, harness TEXT NOT NULL, harness_version TEXT, focus_applied INTEGER CHECK(focus_applied IN (0,1)),
  requested_model TEXT, requested_effort TEXT, prior_findings_seen INTEGER CHECK(prior_findings_seen IN (0,1)),
  PRIMARY KEY(run_id,pass_id)
) STRICT;

CREATE TABLE IF NOT EXISTS brief_metrics (
  run_id TEXT, pass_id TEXT, instruction_tokens INTEGER, brief_tokens INTEGER, brief_bytes INTEGER NOT NULL,
  applied_signals TEXT CHECK(applied_signals IS NULL OR json_valid(applied_signals)),
  PRIMARY KEY(run_id,pass_id), FOREIGN KEY(run_id,pass_id) REFERENCES passes
) STRICT;

CREATE TABLE IF NOT EXISTS review_paths (
  run_id TEXT REFERENCES runs, path TEXT NOT NULL, PRIMARY KEY(run_id,path)
) STRICT;

CREATE TABLE IF NOT EXISTS dedicated_checks (
  run_id TEXT, pass_id TEXT, defect_id TEXT NOT NULL,
  PRIMARY KEY(run_id,pass_id), UNIQUE(run_id,defect_id),
  FOREIGN KEY(run_id,pass_id) REFERENCES passes
) STRICT;

CREATE TABLE IF NOT EXISTS results (
  run_id TEXT, pass_id TEXT, recorded_at TEXT DEFAULT CURRENT_TIMESTAMP,
  status TEXT NOT NULL CHECK(status IN ('complete','partial','failed','timeout','cancelled')),
  worker_id TEXT, actual_model TEXT, model_version TEXT, actual_effort TEXT,
  access TEXT CHECK(access IN ('api','subscription','other')), provider TEXT,
  input_tokens_by_call TEXT CHECK(json_valid(input_tokens_by_call) OR input_tokens_by_call IS NULL),
  peak_input_tokens INTEGER, total_input_tokens INTEGER, context_limit_tokens INTEGER,
  compactions INTEGER, output_tokens INTEGER, duration_seconds REAL, cost_usd REAL, tool_calls INTEGER,
  coverage TEXT, gaps TEXT, result TEXT, check_evidence TEXT,
  PRIMARY KEY(run_id,pass_id), FOREIGN KEY(run_id,pass_id) REFERENCES passes
) STRICT;

CREATE TABLE IF NOT EXISTS candidates (
  run_id TEXT, candidate_id TEXT, pass_id TEXT NOT NULL, defect_id TEXT NOT NULL,
  location TEXT NOT NULL, claim TEXT NOT NULL, PRIMARY KEY(run_id,candidate_id),
  FOREIGN KEY(run_id,pass_id) REFERENCES passes
) STRICT;

CREATE TABLE IF NOT EXISTS scenario_plans (
  run_id TEXT REFERENCES runs, scenario TEXT NOT NULL, priority INTEGER NOT NULL,
  case_input TEXT CHECK(case_input IS NULL OR json_valid(case_input)),
  PRIMARY KEY(run_id,scenario)
) STRICT;

CREATE TABLE IF NOT EXISTS scenario_checks (
  run_id TEXT, pass_id TEXT, scenario TEXT NOT NULL, action TEXT NOT NULL,
  initial_state TEXT NOT NULL CHECK(json_valid(initial_state)),
  expected TEXT NOT NULL CHECK(json_valid(expected)),
  actual TEXT CHECK(actual IS NULL OR json_valid(actual)),
  base_actual TEXT CHECK(base_actual IS NULL OR json_valid(base_actual)),
  base_evidence TEXT,
  status TEXT NOT NULL CHECK(status IN ('passed','failed','blocked')),
  evidence TEXT NOT NULL, defect_id TEXT,
  CHECK(status='blocked' OR actual IS NOT NULL),
  CHECK((status='failed')=(defect_id IS NOT NULL)),
  PRIMARY KEY(run_id,pass_id,scenario),
  FOREIGN KEY(run_id,pass_id) REFERENCES results
) STRICT;

CREATE VIEW IF NOT EXISTS scenario_coverage AS
  WITH actions AS (
    SELECT run_id,scenario FROM scenario_plans
    UNION SELECT run_id,scenario FROM scenario_checks
  )
  SELECT a.run_id,a.scenario,p.priority,
    EXISTS(SELECT 1 FROM scenario_checks c WHERE c.run_id=a.run_id
      AND c.scenario=a.scenario AND c.status IN ('passed','failed')) AS checked
  FROM actions a LEFT JOIN scenario_plans p USING(run_id,scenario);

CREATE TABLE IF NOT EXISTS checks (
  run_id TEXT, defect_id TEXT, pass_id TEXT, method TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK(verdict IN ('confirmed','rejected','unknown')),
  evidence TEXT NOT NULL, PRIMARY KEY(run_id,defect_id,pass_id,method),
  FOREIGN KEY(run_id,pass_id) REFERENCES passes
) STRICT;

CREATE TABLE IF NOT EXISTS findings (
  run_id TEXT REFERENCES runs, defect_id TEXT, category TEXT NOT NULL,
  scope_status TEXT,
  severity TEXT NOT NULL CHECK(severity IN ('critical','major','minor','unknown')),
  trigger TEXT NOT NULL, impact TEXT NOT NULL, evidence TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK(verdict IN ('confirmed','rejected','unknown')),
  reported INTEGER NOT NULL CHECK(reported IN (0,1)), pre_existing INTEGER CHECK(pre_existing IN (0,1)),
  PRIMARY KEY(run_id,defect_id)
) STRICT;

CREATE VIEW IF NOT EXISTS verifier_conflicts AS
  SELECT run_id, defect_id FROM checks JOIN passes USING(run_id,pass_id)
  WHERE role IN ('verifier','correction')
  GROUP BY run_id, defect_id
  HAVING count(*) FILTER (WHERE verdict='confirmed') > 0
     AND count(*) FILTER (WHERE verdict='rejected') > 0;

CREATE TABLE IF NOT EXISTS verdict_resolutions (
  run_id TEXT, defect_id TEXT, verdict TEXT NOT NULL CHECK(verdict IN ('confirmed','rejected')),
  reason TEXT NOT NULL, evidence TEXT NOT NULL, resolved_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(run_id,defect_id),
  FOREIGN KEY(run_id,defect_id) REFERENCES findings
) STRICT;

CREATE TABLE IF NOT EXISTS questions (
  run_id TEXT REFERENCES runs, question_id TEXT, defect_id TEXT, category TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('user_input','product_decision','production_decision')),
  question TEXT NOT NULL, reason TEXT NOT NULL, owner TEXT NOT NULL,
  blocking INTEGER NOT NULL CHECK(blocking IN (0,1)), opened_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(run_id,question_id)
) STRICT;

CREATE TABLE IF NOT EXISTS resolutions (
  run_id TEXT, question_id TEXT, answer TEXT NOT NULL, source TEXT NOT NULL,
  resolved_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(run_id,question_id),
  FOREIGN KEY(run_id,question_id) REFERENCES questions
) STRICT;

CREATE TABLE IF NOT EXISTS feedback (
  run_id TEXT, defect_id TEXT, decision TEXT NOT NULL CHECK(decision IN ('confirmed','rejected','unknown')),
  source TEXT NOT NULL, recorded_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(run_id,defect_id), FOREIGN KEY(run_id,defect_id) REFERENCES findings
) STRICT;

CREATE TABLE IF NOT EXISTS comparisons (
  run_id TEXT REFERENCES runs, later_review_id TEXT, reviewer TEXT NOT NULL, model TEXT,
  comparable INTEGER NOT NULL CHECK(comparable IN (0,1)), reason TEXT NOT NULL,
  miss_count INTEGER, recorded_at TEXT DEFAULT CURRENT_TIMESTAMP,
  CHECK((comparable=0 AND miss_count IS NULL) OR (comparable=1 AND miss_count IS NOT NULL AND miss_count>=0)),
  PRIMARY KEY(run_id,later_review_id)
) STRICT;

CREATE TABLE IF NOT EXISTS misses (
  run_id TEXT, later_review_id TEXT, defect_id TEXT, category TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('critical','major','minor')),
  stage TEXT NOT NULL CHECK(stage IN ('discovery','verification','report','unknown')),
  evidence TEXT NOT NULL, PRIMARY KEY(run_id,later_review_id,defect_id),
  FOREIGN KEY(run_id,later_review_id) REFERENCES comparisons
) STRICT;

CREATE VIEW IF NOT EXISTS recurring AS
  SELECT project,category,count(DISTINCT subject) AS subjects FROM (
    SELECT project,subject,category FROM runs JOIN findings USING(run_id)
      LEFT JOIN feedback USING(run_id,defect_id)
      WHERE status='complete' AND stale=0 AND pre_existing=0
        AND (scope_status IS NULL OR scope_status='in_scope')
        AND coalesce(decision,verdict)='confirmed'
    UNION
    SELECT project,subject,category FROM runs JOIN comparisons USING(run_id)
      JOIN misses USING(run_id,later_review_id)
      WHERE status='complete' AND stale=0 AND comparable=1
  ) WHERE category <> 'other' GROUP BY project,category;

CREATE TABLE IF NOT EXISTS assignment_specs (
  run_id TEXT, pass_id TEXT, spec TEXT NOT NULL CHECK(json_valid(spec)),
  PRIMARY KEY(run_id,pass_id), FOREIGN KEY(run_id,pass_id) REFERENCES passes
) STRICT;

CREATE TABLE IF NOT EXISTS recoveries (
  run_id TEXT, pass_id TEXT, original TEXT NOT NULL, previous TEXT NOT NULL,
  attempt INTEGER NOT NULL CHECK(attempt IN (1,2)), reason TEXT NOT NULL,
  PRIMARY KEY(run_id,pass_id), UNIQUE(run_id,original,attempt), UNIQUE(run_id,previous),
  FOREIGN KEY(run_id,pass_id) REFERENCES passes,
  FOREIGN KEY(run_id,previous) REFERENCES passes,
  FOREIGN KEY(run_id,original) REFERENCES assignment_specs
) STRICT;

CREATE VIEW IF NOT EXISTS current_passes AS
  SELECT p.*,coalesce(r.original,p.pass_id) AS original,coalesce(r.attempt,0) AS attempt
  FROM passes p LEFT JOIN recoveries r USING(run_id,pass_id)
  WHERE NOT EXISTS (SELECT 1 FROM recoveries x WHERE x.run_id=p.run_id AND x.previous=p.pass_id);
