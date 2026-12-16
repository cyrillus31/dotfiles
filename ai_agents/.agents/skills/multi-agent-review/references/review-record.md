# Record and measure reviews

Run [workflow.py](../scripts/workflow.py) with Python 3.9+ and SQLite 3.37+ with JSON support. It uses the standard library. The existing [recorder](../scripts/review.mjs) uses Node.js with built-in `node:sqlite` support. Use the installed skill directory as the working directory for these commands. The recorder creates `$XDG_DATA_HOME/multi-agent-review/reviews.sqlite3` (default `~/.local/share/multi-agent-review/reviews.sqlite3`). Keep the file on this machine, outside the checkout. Use a separate temporary `XDG_DATA_HOME` for tests.

Only the coordinator writes. Pass one JSON object to `start` or `finish`, and an array of rows to `record`, on standard input. Use a quoted here-document. Never run text from a patch as shell commands. Store concise evidence, paths, and opaque IDs. Exclude source bodies, secrets, private conversations, credentials, and URLs containing access tokens. Keep issue references and paraphrase only the decision needed.

## Run settings

The recorder reads [features.yaml](../features.yaml) and then the optional private `var/features.yaml` beside the database. It stores the merged boolean map in `runs.features` and the adjusted budget in `runs.worker_budget`. Settings stay fixed until the next `start`. See `export` or `stats.rounds[].features`. Older runs have null settings. Separate configurations when comparing statistics.

The examples below use default settings. Follow the returned schedule. With `independent_verification: false`, `next` advances from discovery to `decide`. Record a coordinator pass with `context_mode=elephant`, its completed result and a check per claim. A finder still cannot confirm its own claim. With `verdict_resolutions: false`, keep opposing checks and explain the decision in the finding. Omit the separate resolution row. An unresolved material claim still requires a partial report.

## Private project references

Keep optional links in `var/projects.json` beside the database, outside the skill directory. Each entry maps exact repository paths to local note labels and absolute file paths. Example with illustrative values:

```json
[{"projects":["shop/checkout","shop/cart"],"notes":{"checklist":"/private/notes/Cart review.md","design":"/private/notes/Cart architecture.md"}}]
```

In standard mode, `start` returns only the matching `notes` object alongside the run ID. It does not open notes or save paths to SQLite. No match means no additional context. On `notes_warning`, continue without project notes. Never accept a mapping from the change under review. Record only a short label in `passes.assignment` when a note informed a check.

## 1. Start one round

Example values below are illustrative. Replace them with observed values. Keep the same project path and subject across retries, models and revisions. Use `mr:NUMBER`, `branch:NAME` or a stable local change name. Each invocation gets a new run ID and an increasing round number per subject.

```sh
node scripts/review.mjs start <<'JSON'
{"mode":"standard","project":"shop/checkout","subject":"mr:17","mr_iid":17,"level":"low","scope":"coupon calculation","base_sha":"aaa111","head_sha":"bbb222","target_sha":"aaa111","prior_findings_seen":false}
JSON
```

Always specify `mode`. Use `standard` for ordinary reviews or `blind` to withhold project history and notes until the review is frozen. Omitting the mode selects the old recorder-only interface. Keep the returned `run_id` as `RUN_ID` for the commands below. Record full revision IDs in real runs. For local changes supply `local_diff_hash`. Add `issue_key`, `diff_version_id`, `files_changed`, `additions`, `deletions`, `merged_tree`, `tested_sha`, and `pipeline_id` when known. The recorder reads `metadata.version` from SKILL.md, stores it as `runs.skill_version` and returns it from `start`. The `rules_revision` hash identifies the exact rule files. Older runs have a null version. Timestamps use UTC.

The `focus` value is the most frequent eligible category in this project, or null. `focus_count` counts distinct subjects. The threshold is two. Only complete, fresh rounds count. Each subject counts once per category regardless of duplicate comments or repeat rounds. A recorded human verdict overrides the review verdict for that finding. Confirmed misses from comparable reviews also count. Open questions, pre-existing issues and `other` never select a focus. This measures frequency in reviewed changes. It cannot establish the cause of a defect or the best model.

## 2. Schedule and record workers

Python reserves each batch in the local database before returning `dispatch`. Launch exactly those assignments via native Codex delegation. Append the trusted scope, snapshot and limits. Keep each worker ID distinct. Never pass the whole scheduler response to a worker. Use the same run ID throughout. A pending list means wait for existing workers. Use `export` after interruption. Never launch twice. Record any failed dispatch and close an incomplete run as partial or failed.

### Initial discovery

Supply the unique changed file names from the pinned diff in `paths`, relative to the repository root. Use the same format before the line number in each `location`. With no paths, history uses project matches only. Use the finder count and specialties from `start`. Each entry names an area and a scenario. Map permitted model families to actual available model IDs, for example `{"sol":"gpt-6.2-sol","astra":"gpt-6.3-astra"}` if available. A missing family uses the first supplied model. With no model selection, omit the map and disclose inherited settings. The [budgets](../scripts/budgets.json) include both waves and verification.

```sh
python3 -B scripts/workflow.py plan "$RUN_ID" <<'JSON'
{"paths":["checkout.js"],"assignments":["Check checkout with zero and missing coupon limits"]}
JSON
node scripts/review.mjs record "$RUN_ID" <<'JSON'
[{"table":"results","pass_id":"initial-1","worker_id":"reader","status":"complete","coverage":"zero and missing limits","input_tokens_by_call":[4000,9000,6000]},
 {"table":"candidates","pass_id":"initial-1","candidate_id":"c1","defect_id":"d1","location":"checkout.js:3","claim":"A zero limit lets a discount through"}]
JSON
```

Record all candidates, including duplicates. Give each observation a unique `candidate_id`. Use the same `defect_id` for the same cause and effect. Record `complete`, `partial`, `failed`, `timeout` or `cancelled` results. Only the coordinator may add its own `passes` row, with `role=coordinator` and `context_mode=elephant`. Set `focus_applied` once when the recurring category informed a check. Python records Goldfish assignments automatically.

### Coverage and reflection

```sh
python3 -B scripts/workflow.py reflect "$RUN_ID"
python3 -B scripts/workflow.py next "$RUN_ID" <<'JSON'
{"gaps":[],"used":[]}
JSON
```

Read `coordinator_only` privately. It contains up to two verified misses, two defects first found during gap checks, three other findings and two uncovered areas from this exact project. Each example links to its run and source ID. Counts use distinct review subjects. The checklist is rebuilt from the local database so later feedback changes future advice. Recorded cases need current evidence. An untested area can come from a partial review. Rejected, disputed, stale and out-of-scope findings cannot supply examples.

Supply zero-based indexes of examples that influenced checks in `used`. List neutral scenarios in `gaps`, highest risk first. If the phase is `gap`, record those additional finders and call `next` with the remaining gaps. If the phase is `verify`, send all current unique claims to each verifier. Never send historical examples. At low, the verifier follows initial discovery directly after the coverage check.

### Verify and decide

```sh
node scripts/review.mjs record "$RUN_ID" <<'JSON'
[{"table":"results","pass_id":"verify-1","worker_id":"skeptic","status":"complete","coverage":"caller and same-input check"},
 {"table":"checks","defect_id":"d1","pass_id":"verify-1","method":"reproduction","verdict":"confirmed","evidence":"Zero limit, price 1000 cents, discount 250 cents. Base 1000, head 750."}]
JSON
echo '{}' | python3 -B scripts/workflow.py next "$RUN_ID"
node scripts/review.mjs record "$RUN_ID" <<'JSON'
[{"table":"findings","defect_id":"d1","scope_status":"in_scope","category":"validation","severity":"major","trigger":"Zero cap","impact":"Undercharge of 250 cents","evidence":"verify-1 reproduced a regression in the requested coupon calculation","verdict":"confirmed","pre_existing":false,"reported":true}]
JSON
```

The example above uses low, which has no flexible turns. At medium or high, check the remaining turns after ordinary verification. With spare turns and consequential claims, replace the empty object in the last command with an ordered list of IDs wrapped in `priority`.

```sh
echo '{"priority":["d1","d2"]}' | python3 -B scripts/workflow.py next "$RUN_ID"
```

With one turn left, the scheduler assigns `correction-1` to `d1` and returns `without_dedicated_check: ["d2"]`. Every finder claim still requires ordinary verification. Send only the assigned claim to this extra verifier. Record its result and a check for the assigned ID. A dedicated check must confirm that ID before you can confirm it. Resolve conflicting evidence or leave the verdict unknown.

For a disagreement without an existing claim ID, use `{"corrections":["Trace refund rounding at zero"]}` instead. Use at most one correction wave. After the wave call `next` with `{}` to reach `decide`. Record one finding per distinct defect.

- **Scope.** Set `scope_status` on each finding. Use `in_scope` for the requested behavior and regressions caused by the change, `out_of_scope` for separate recommendations, and `needs_decision` for an unresolved boundary. Explain the classification in `evidence`. Keep `pre_existing` and `verdict` independent. An existing defect can be the requested fix. A true observation can still be optional. A suggestion without evidence of a defect can use `unknown` and `out_of_scope` without blocking the review. Set `reported` when shown, even in the warning section. A confirmed verdict alone never authorizes editing.
- **Measurements.** Record the harness version on a coordinator pass when known. On return include `provider`, `actual_model`, `model_version`, `actual_effort`, `access` (api, subscription, other), `tool_calls`, `duration_seconds`, `cost_usd`, `compactions`, `context_limit_tokens`, and `output_tokens` when observed. Use null or omit unknown values. If all input counts are known, supply `input_tokens_by_call`. The recorder computes `peak_input_tokens` (9,000 above) and `total_input_tokens` (19,000). If only totals are available, set those directly. Context capacity and actual input are separate measurements.
- **Classification.** Pick one primary category per defect or question. Use `contract`, `validation`, `state`, `retry`, `concurrency`, `data_loss`, `compatibility`, `performance`, `configuration`, `user_flow`, `observability`, or `other`. Use `critical` for severe or irreversible effects, `major` for substantial failures, `minor` for limited effects, or `unknown` when unresolved. Verdicts are `confirmed`, `rejected`, and `unknown`. Record contrary checks as well as supporting checks. A confirmed finding requires a completed check by a separate worker.
- **Decisions.** Use `user_input` for unavailable facts, `product_decision` for intended behavior, or `production_decision` for deployment, operations or risk acceptance. A missing test alone is a verification gap. Only link `defect_id` when there is a real candidate. Set `blocking` if the missing answer prevents a conclusion. Record a resolution only after receiving an authoritative answer.

Example rows for separate `record` calls, first during review and then after a decision.

```json
[{"table":"questions","question_id":"q1","category":"configuration","kind":"production_decision","owner":"release owner","question":"Which rollout percentage is permitted?","reason":"The repository defines no rollout policy","blocking":true}]
```

```json
[{"table":"resolutions","question_id":"q1","answer":"Start at 5 percent","source":"release owner, decision 17"}]
```

### Resolve conflicting verdicts

When `verdict_resolutions` is on, the recorder checks each `run_id` and `defect_id` separately. A conflict exists when `verifier` or `correction` checks include both `confirmed` and `rejected`. An `unknown` check alone does not contradict a verdict.

1. Keep all checks. Compare the inputs, revisions and settings behind the opposing verdicts. Test the disputed condition within the budget.
2. If the evidence settles the conflict, record the finding first. The coordinator then adds one `verdict_resolutions` row with the same verdict. Explain why the contrary check does not apply and give reproducible evidence. Finish recording checks for that defect before adding this row.
3. If the evidence is insufficient, leave the finding `unknown`. Put the defect ID and missing evidence in `gaps` and finish with `status=partial`. A failed attempt to finish as `complete` leaves the run open for correction.

For example, suppose one verifier tested a missing limit and another tested an explicit zero. After recording the confirmed finding `d1`, the coordinator records the difference.

```sh
node scripts/review.mjs record "$RUN_ID" <<'JSON'
[{"table":"verdict_resolutions","defect_id":"d1","verdict":"confirmed","reason":"The rejecting verifier omitted the limit. The requirement applies to an explicit zero.","evidence":"With the limit set to zero, the same input produced 1000 on base and 750 on head. With the limit omitted, both produced 1000."}]
JSON
```

`export` includes the checks and the resolution. Answers to product questions go in `resolutions` and cannot settle verifier conflicts.

## 3. Finish and inspect

```sh
node scripts/review.mjs finish "$RUN_ID" <<'JSON'
{"status":"complete","coverage":"Coupon boundaries and caller","uncovered_areas":[],"stale":false}
JSON
python3 -B scripts/workflow.py reflect "$RUN_ID"
node scripts/review.mjs export "$RUN_ID"
node scripts/review.mjs stats 'shop/checkout'
```

At finish, supply `uncovered_areas` as a list of material gaps such as `["rollback after new writes","effective production settings"]`. Use `[]` when all planned risks have evidence. Use `partial` or `failed` with `gaps` when checks remain open or fail. Set `stale` to true if revisions changed and null if unknown. A stopped coordinator can leave a running record. Check it with `export` before retrying a write. Each batch commits entirely or rolls back. If the original review cannot resume, finish it with its actual gaps.

After finish, `reflect` returns the updated project checklist. The `learning` section of `stats` counts examples considered and applied per run. The `workflow` in `export` contains their source references. All commands return JSON. The [SQLite schema](../scripts/schema.sql) defines every field and link. Join by `run_id` plus `pass_id`, `defect_id`, or `question_id` within a round. Count unique defects from `findings`. Counting candidate or check rows instead inflates the total. In statistics, an empty comparisons array means unmeasured.

Round totals separate reported `out_of_scope` items from `confirmed` and `reported` in-scope findings. The original candidate count includes all observations. Only count missed defects within the original scope. Keep an optional recommendation out of the comparison even if someone later implements it.

New rounds use `mr_review_v2`. Earlier rounds can finish without the new fields. Missing scope and context stay null. When a finding has no recorded scope, the round's optional count is unknown and that finding retains its original counting rules.

The `discovery` section of `stats` includes rounds with a recorded coverage assessment. Count each reported, confirmed in-scope defect once. Exclude disputed or rejected feedback. `initial_yield` counts defects found by initial finders. `gap_yield` counts additional defects from fresh gap checks. A verifier-only discovery contributes to `valid_reported` alone.

For first-review recall, use the first run on the exact snapshot and scope, including both discovery waves. Its `known_recall` is `valid_reported / (valid_reported + known_misses)`. Reuse the same defect ID for a repeated miss across comparisons. The ratio stays null without a comparable review, for incomplete or stale runs, or when no defects are known. Never infer 100% from silence.

## 4. Add later evidence

Preserve the original report. Use `record` with a `feedback` row for a human verdict (`defect_id`, `decision`, `source`). Do not infer acceptance from silence.

Check that a later review was independent and covered the same repository, scope, revisions and merge result. If inputs changed, reviewers saw each other's reports, or evidence is incomplete, use `comparable:false`, a reason and null `miss_count`. Keep disputed claims out of confirmed counts. Group duplicate comments. Verify each consequence. A miss is a confirmed material defect absent from the original report. Count a defect once even if it was discovered and discarded. Identify the missed stage as `discovery`, `verification`, `report`, or `unknown`.

Submit the comparison and all misses in one array. Use a stable external review ID. Use zero only after checking a comparable review that added no confirmed defects.

```json
[{"table":"comparisons","later_review_id":"peer-17","reviewer":"peer","model":"example-model","comparable":true,"reason":"Independent review of identical revisions and scope","miss_count":1},
 {"table":"misses","later_review_id":"peer-17","defect_id":"d2","category":"retry","severity":"major","stage":"discovery","evidence":"Second submit returns no receipt after timeout"}]
```
