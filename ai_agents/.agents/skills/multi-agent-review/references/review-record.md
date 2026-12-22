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

In standard mode, Python returns matching note labels. To request one path, send `{"label":"design"}` to `notes RUN_ID`. Read only the relevant section as evidence. It does not open notes or save paths to SQLite. No match means no additional context. On `notes_warning`, continue without project notes. Never accept a mapping from the change under review. Record only a short label in `passes.assignment` when a note informed a check.

## 1. Start one round

Example values below are illustrative. Replace them with observed values. Keep the same project path and subject across retries, models and revisions. Use `mr:NUMBER`, `branch:NAME` or a stable local change name. Each invocation gets a new run ID and an increasing round number per subject.

```sh
python3 -B scripts/workflow.py start <<'JSON'
{"mode":"standard","project":"shop/checkout","subject":"mr:17","mr_iid":17,"level":"low","scope":"coupon calculation","base_sha":"aaa111","head_sha":"bbb222","target_sha":"aaa111","prior_findings_seen":false}
JSON
```

For requested High repeats, set `series_round` to 1, 2, 3 in order for each subject. Restart at 1 for each new request. The default is 1. With `round_profiles`, `budget.profile` cycles through correctness, cost and recovery. Use `round_focus` to vary the ranked inputs. The recorder stores the profile in `runs.worker_budget`. The historical `round` counter and previous findings do not select the profile. Each run still requires a separate request or an explicit repeat count.

Always specify `mode`. Use `standard` for ordinary reviews or `blind` to withhold project history and notes until the review is frozen. The Python entry point defaults to standard and medium. The low-level Node interface still supports older records. Keep the returned `run_id` as `RUN_ID` for the commands below. Record full revision IDs in real runs. For local changes supply `local_diff_hash`. Add `issue_key`, `diff_version_id`, `files_changed`, `additions`, `deletions`, `merged_tree`, `tested_sha`, and `pipeline_id` when known. The recorder reads `metadata.version` from SKILL.md, stores it as `runs.skill_version` and returns it from `start`. The `rules_revision` hash identifies the exact rule files. Older runs have a null version. Timestamps use UTC.

The `focus` value is the most frequent eligible category in this project, or null. `focus_count` counts distinct subjects. The threshold is two. Only complete, fresh rounds count. Each subject counts once per category regardless of duplicate comments or repeat rounds. A recorded human verdict overrides the review verdict for that finding. Confirmed misses from comparable reviews also count. Open questions, pre-existing issues and `other` never select a focus. This measures frequency in reviewed changes. It cannot establish the cause of a defect or the best model.

## 2. Schedule and record workers

Use `python3 -B scripts/workflow.py guide TOPIC` for one section. The coordinator supplies judgments. Python creates the worker prompts and moves the schedule forward. The recorder stores each submitted batch in one transaction. If an interruption occurs after recording, check `export` before retrying. Call `advance RUN_ID` only to resume an already recorded wave.

### Initial discovery

With `flexible_limits`, workers continue while they make progress. Report a concrete blocker when progress stops. A worker has no skill-imposed call or word limit. Platform limits still apply. Disable this flag to restore the level's limits.

With `assignment_recovery`, list each material requirement separately under its finder in `required_checks`. Selected enabled `checks` also require evidence. Use short, neutral names. For example, assign `{"required_checks":{"initial-2":["read all pages","restore selected page"]}}`. The worker must supply coverage and a source with the outcome for each key in `check_evidence`. Check that the source supports the outcome. Record skipped work as a gap even when the worker claims success. The recorder can detect missing evidence. It cannot judge its accuracy.

With four specialized High finders and `technical_specialties`, assign caller outcomes, SQL or other resource costs, data lifecycle and equivalent operations in order. Check only paths reachable within scope. For example, if a caller exists only in a dependent change, inspect that caller as context. Do not spend a spare turn looking for an excluded endpoint. A difference between two operations needs a shared requirement before it counts as a defect.

For a pinned Git change set `source` to the absolute repository directory. The scheduler compares the two recorded commits. Local uncommitted edits are outside this scan. Omit the path when unavailable. Disclose a skipped scan. A patch over 2,000,000 bytes returns `scan_limit`. Scan failures leave the plan unreserved. Retry with the correct path or omit it.

When `user_scenario` is on, the first finder traces one ordinary action. See `guide scenarios` for the three optional extensions. The second finder (the first for Low reviews) gets at most one question per matching pattern. The switches are `test_reload` for browser test reloads, `private_import` for Python private imports and `conditional_kwargs` for conditional keyword expansions. Reload checks also require `test_quality`. These single-line patterns can miss multiline constructs. Check the actual contract before reporting an issue. The scheduler stores each worker’s list of applied names as JSON in `brief_metrics.applied_signals`. Earlier rows have null. The plan returns detected patterns in `diff_signals`. It sends no patch text.

Send unique repository-relative paths and one assignment per finder in the returned budget. Use the returned specialties in order. Check the available model IDs and reasoning efforts before planning. Include only available models in `models`, for example `{"astra":"gpt-6.3-astra","sol":"gpt-6.2-sol"}`. Every role prefers Astra 6.3 at medium effort for Low and Medium reviews and high effort for High reviews. If Astra is unavailable, supply only `{"sol":"gpt-6.2-sol"}` for Sol 6.2 High. An omitted map requests Astra. An empty map or unsupported IDs alone stop planning before any job is reserved. Report the missing model. If Astra becomes unavailable at launch, use only Sol 6.2 High and record the actual settings separately. Select relevant enabled checks for each `initial-N` in `checks`. Use `guide CHECK_NAME` to read a single check.

```sh
python3 -B scripts/workflow.py plan "$RUN_ID" <<'JSON'
{"source":"/work/checkout","paths":["checkout.js"],"models":{"astra":"gpt-6.3-astra","sol":"gpt-6.2-sol"},"scenarios":["apply zero limit"],"assignments":["Check zero and missing limits"],"checks":{"initial-1":["test_quality"]},"required_checks":{"initial-1":["zero limit"]}}
JSON
python3 -B scripts/workflow.py submit "$RUN_ID" <<'JSON'
[{"pass_id":"initial-1","worker_id":"reader","status":"complete","coverage":"checkout.js:3 reads limits","check_evidence":{"zero limit":"checkout.js:3 discounts at zero","test_quality":"checkout.test.js:9 covers missing limits only"},"scenarios":[{"scenario":"apply zero limit","initial_state":{"limit":0,"price":1000},"action":"apply coupon","expected":{"price":1000},"actual":{"price":750},"status":"failed","defect_id":"d1","evidence":"checkout.js:3 treats zero as missing"}],"input_tokens_by_call":[4000,9000,6000],"candidates":[{"defect_id":"d1","location":"checkout.js:3","claim":"An explicit zero limit permits a discount"}]}]
JSON
```

Between these commands, launch only the returned jobs. Send each worker its own `prompt`. Never send the dispatch object. Use distinct worker IDs. Submit observations including duplicates. Reuse the same `defect_id` for the same cause and effect. Python sets candidate IDs. Record `complete`, `partial`, `failed`, `timeout` or `cancelled`. Wait for any `pending` jobs. Never dispatch the same job twice.

### Scenario evidence

When High returns `alternate_states`, the first finder must check two starting states. Keep the action identical. Change one top-level field. Cite a caller or a state transition that can produce each value. For example, check the same read with a stored record present and absent only if the application can reach both states. Avoid impossible field combinations.

With scenario tracking, submit both rows together in `initial-1.scenarios` under distinct names. Use the first assigned case as the starting point, or put the independently chosen primary case first. Preserve the same observation fields. A blocked case needs its own row and evidence. If the worker ran out of time before identifying a case, record a partial result and a gap. Only when no alternative applies, supply `alternate_na` on the completed result with the exact constraint and its source. The recorder saves this reason in coverage. It checks the input difference. The coordinator checks reachability and the reason. Without tracking, document the comparison or limitation in coverage.

If start returns `revision_comparison: true`, read `guide compare` for the paired plan and result fields.

With `behavior_inventory` on, scan changed and removed conditions before choosing one detailed trace. For example, a new field can change how an existing record is saved. Plan “save a record without the field” separately from “save a record with the field”. Check the caller-visible effect for each case. Preserve the technical review. This cue needs `user_scenario` and `scenario_review`.

With `scenario_batching` on, a spare finder assigned an uncovered action can receive two more in `additional_scenarios`. The scheduler keeps explicit priorities and stops at a technical gap or an extra name over 160 characters. It never adds workers. Only recorded evidence counts as coverage. Leave remaining gaps open. This needs scenario tracking and a spare discovery turn.

1. Include `scenarios` when `scenario_coverage` is on. When paired comparison is unavailable or off, send a ranked list such as `{"scenarios":["rename an existing item","cancel an edit"]}` alongside assignments. Use `[]` only if no material actions apply. Keep predicted failures out of assignments. Give the first finder a goal and entry point. Preserve technical assignments.
2. With `user_scenario` on, `independent_scenarios` asks the first finder to choose an action from the caller’s perspective. The `scenario_review` switch replaces the generic trace with concrete initial values and checks which values must stay unchanged. For a service, use the calling program as the actor. With `user_scenario` off, both prompts are off. Coverage recording works independently. With `user_scenario` and `scenario_review` on, `single_change_scenario` asks the finder to vary one input or condition. For example, rename a blue item and check its color before selecting blue again. This applies to the initial trace and uncovered actions within the same budget. For the 0.7.1 worker prompts and scheduling, turn off `behavior_inventory` and `scenario_batching`. Also turn off `single_change_scenario` for the 0.7.0 worker prompts. For 0.6.0, also disable `independent_scenarios`, `scenario_review` and `scenario_coverage`.
3. With tracking on, map equivalent descriptions to the same planned name before submission. Match the starting conditions, action and expected outcome. The recorder compares names literally. Give unrelated actions fresh names. Send the rows under that finder’s `scenarios` in `submit`. Keep states small and omit sensitive data.

```json
{"scenario":"rename an existing item","initial_state":{"name":"draft","color":"blue"},"action":"rename to final","expected":{"name":"final","color":"blue"},"actual":{"name":"final","color":"blue"},"status":"passed","evidence":"items.py:15 updates only name"}
```

Compare the same observable fields and units. Use `passed` for equal JSON objects. Object key order does not matter. Array order does. Use `failed` for a mismatch and supply the same finder’s candidate `defect_id`. It still needs verification. Use `blocked` when evidence is missing. Explain why in `evidence` and omit `actual` if unknown. Give each finder at most one row per name.

Python appends `scenario_gaps` after explicit ranked gaps. Put a missing action first in `next.gaps` to prioritize it. The scheduler can assign it only within spare discovery turns. Unchecked or blocked actions require a partial review until a finder supplies a trace. In `stats PROJECT`, `scenario_coverage` counts unique planned and checked actions. Additional actions stay separate. Zero planned actions means no ratio. An additional blocked action can still prevent completion. Check `scenario_gaps` for its name. Review individual attempts via `export`.

### Compare pinned revisions

When `outcome_contract` is enabled, include a short `goal` from the caller's requirement in each planned case. Keep proposed solutions and expected failures private. Begin at the last state both revisions can reach. Use one ordered action string. For example, use `{"scenario":"resume export","initial_state":{"jobs":0},"action":"request export, reconnect, then open the result","goal":"obtain the requested file"}`. If the base refuses the first step, record that outcome and trace the remaining steps on head. Do not inject intermediate state and call it reachable.

For every checked case with a goal, include `basis` in the scenario result. Give the source and reason for the expectation, for example `"The export contract promises a readable file after completion"`. The recorder prefixes evidence with this basis. Track the final consumer and any visible failure. A successful intermediate write alone cannot establish the outcome. If the requirement cannot be established, record a decision and the gap. Existing plans without goals still work.

With `recheck_success`, one spare High finder receives the highest priority passing goal after explicit gaps and unchecked cases. This requires gap discovery and paired comparisons. The finder sees the planned case without earlier conclusions. Submit the same scenario name and inputs. Send new defects through ordinary verification. A missing or blocked recheck requires partial status.

`revision_comparison` requires `scenario_coverage` and full Git commit IDs for base and head. A review of uncommitted changes with `local_diff_hash` uses regular scenario evidence. Disclose this limit. Set `revision_comparison: false` to use the name-only plan and original dispatch. The worker limits stay fixed.

Send `scenarios` in priority order with one object per case. Each object has `scenario`, `initial_state` and `action`. Use small, non-sensitive values and a specific caller action. The scheduler sends one case to each initial finder in rank order alongside their specialty. Remaining and blocked cases can go to the gap wave. A verifier receives the starting state and action for each distinct case linked to a claim. The verifier checks these inputs independently.

```json
{"scenario":"rename a blue item","initial_state":{"name":"draft","color":"blue"},"action":"rename to final"}
```

Start each revision from the same input and settings. Inspect the result after the same action. Use a code trace or an approved isolated check. Record the base result in `base_actual` and its evidence in `base_evidence`. Record the head result in `actual` and its evidence in `evidence`. Cite the relevant source location or observed check on each revision. Compare the same fields and use the same units. Record the expected head result in `expected`. A difference between revisions can be intentional. A head mismatch needs a candidate and independent verification. If the same failure occurs on base, check whether fixing it is in scope. If either result is unknown, mark the case `blocked` and give the reason.

```json
{
  "scenario":"rename a blue item","initial_state":{"name":"draft","color":"blue"},"action":"rename to final",
  "expected":{"name":"final","color":"blue"},"base_actual":{"name":"final","color":"blue"},
  "actual":{"name":"final","color":"gray"},"status":"failed","defect_id":"d1",
  "base_evidence":"items.py:15 preserves color","evidence":"items.py:17 replaces color with the default"
}
```

The recorder requires the same initial state and action as the plan. It rejects a passed or failed case without both observations and evidence. A blocked case remains a gap. `stats PROJECT` reports `paired_checked` for planned cases checked on both revisions. `export RUN_ID` includes the case inputs and both observations.

### Coverage and reflection

With `assignment_recovery`, submit the result, checks and scenarios together. An active worker stays pending. If a worker exits without a result, the coordinator must submit the observed failure, for example `[{"pass_id":"initial-2","status":"failed","gaps":"Worker exited before inspection"}]`. Do not invent a worker ID. Respect user cancellation. Stop the entire run if isolation fails.

Python schedules up to two fresh attempts per unfinished assignment before moving to the next phase. Each retry repeats the full assignment with its pinned inputs and checks. The new worker gets no earlier verdict. For example, send the result of `initial-2-retry-1` with its new worker ID. The original result remains in the log. Only the latest attempt fills the slot. Retries use a separate allowance. Empty `next.gaps` cannot clear missing worker evidence. After both attempts fail, report the returned blockers or remaining partial finders. Never claim complete coverage.

After retries or with recovery disabled, if `verify_partial_finders` is enabled, the scheduler can verify existing claims when a finder returns `partial` with a worker ID, coverage and gaps. Keep these gaps in the report. The recorder still rejects `complete`. Failed, timed-out, cancelled or unidentified workers, incomplete verifiers and missing claim evidence cannot use this exception. Stop if worker isolation failed.

After initial results, Python returns a private list of lesson labels. If one matters, pass `{"index":0}` to `lookup RUN_ID` for that entry. The first index is zero. Only the coordinator may inspect lessons. Check whether the preconditions still exist. Convert a relevant risk into a neutral assignment. Blind mode withholds history and notes.

```sh
python3 -B scripts/workflow.py next "$RUN_ID" <<'JSON'
{"gaps":[],"used":[]}
JSON
```

List lesson indexes that influenced checks in `used`. Send material gaps in priority order. For a scheduled extra finder, select checks with e.g. `"checks":{"gap-1":["rollback"]}` only if flexible turns remain and gap discovery is on. Submitting gap results starts verification. Retain any uncovered areas for the report.

### Verify and decide

```sh
python3 -B scripts/workflow.py submit "$RUN_ID" <<'JSON'
[{"pass_id":"verify-1","worker_id":"skeptic","status":"complete","coverage":"same input","checks":[{"defect_id":"d1","method":"reproduction","verdict":"confirmed","evidence":"Zero limit, price 1000 cents, discount 250 cents. Base 1000, head 750."}]}]
JSON
```

Python advances automatically if no extra checks are available. When it returns `next_options`, send `next` either `{}` to decide, `{"priority":["d1","d2"]}` for dedicated checks or `{"corrections":["Trace rounding at zero"]}` for a disagreement without an ID. Use only offered options. With one spare turn, only d1 gets a dedicated check. The scheduler lists d2 in `without_dedicated_check`. A dedicated verifier must confirm the claim before the coordinator can confirm it. Submit the correction wave once.

In phase `decide`, record one finding per defect. Resolve returned conflicts with `guide conflict`. Use `guide fields` for categories and scope, `guide questions` for open decisions and `guide metrics` for measurements.

```sh
python3 -B scripts/workflow.py record "$RUN_ID" <<'JSON'
[{"table":"findings","defect_id":"d1","scope_status":"in_scope","category":"validation","severity":"major","trigger":"Zero cap","impact":"Undercharge of 250 cents","evidence":"Same input reproduced the regression on head only.","verdict":"confirmed","pre_existing":false,"reported":true}]
JSON
```

### Finding fields

- **Scope.** Set `scope_status` on each finding. Use `in_scope` for the requested behavior and regressions caused by the change, `out_of_scope` for separate recommendations, and `needs_decision` for an unresolved boundary. Explain the classification in `evidence`. Keep `pre_existing` and `verdict` independent. An existing defect can be the requested fix. A true observation can still be optional. A suggestion without evidence of a defect can use `unknown` and `out_of_scope` without blocking the review. Set `reported` when shown, even in the warning section. A confirmed verdict alone never authorizes editing.
- **Classification.** Pick one primary category per defect or question. Use `contract`, `validation`, `state`, `retry`, `concurrency`, `data_loss`, `compatibility`, `performance`, `configuration`, `user_flow`, `observability`, or `other`. Use `critical` for severe or irreversible effects, `major` for substantial failures, `minor` for limited effects, or `unknown` when unresolved. Verdicts are `confirmed`, `rejected`, and `unknown`. Record contrary checks as well as supporting checks. A confirmed finding requires a completed check by a separate worker.

### Context measurements

- **Measurements.** Record the harness version on a coordinator pass when known. On return include `provider`, `actual_model`, `model_version`, `actual_effort`, `access` (api, subscription, other), `tool_calls`, `duration_seconds`, `cost_usd`, `compactions`, `context_limit_tokens`, and `output_tokens` when observed. Use null or omit unknown values. If all input counts are known, supply `input_tokens_by_call`. The recorder computes `peak_input_tokens` (9,000 above) and `total_input_tokens` (19,000). If only totals are available, set those directly. Context capacity and actual input are separate measurements.

`passes.requested_model` stores the ID in the dispatch request. Use harness or provider metadata for `results.actual_model` and `results.model_version`. The latter is the exact revision or snapshot ID when reported. A request for `gpt-6.2-sol` alone leaves both result fields null. A worker's statement about its identity is insufficient. `stats PROJECT` groups `passes` by requested model, reported model and reported version. Join `worker_models` to `rounds` by `run_id` to compare outcomes by worker configuration. That records which workers took part in the run. It cannot isolate the effect of one model.

The `brief_metrics` export records UTF-8 bytes per generated worker prompt. With a local `tiktoken` installation and cached `o200k_base` vocabulary, Python also counts `instruction_tokens` for fixed and selected instructions and `brief_tokens` for the entire generated prompt, including review data. Missing counts stay null. The scheduler does not download a vocabulary. These counts exclude system messages, code reads, tool responses and any text supplied separately. Compare them with the observed peak input per call.

### Open questions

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
python3 -B scripts/workflow.py record "$RUN_ID" <<'JSON'
[{"table":"verdict_resolutions","defect_id":"d1","verdict":"confirmed","reason":"The rejecting verifier omitted the limit. The requirement applies to an explicit zero.","evidence":"With the limit set to zero, the same input produced 1000 on base and 750 on head. With the limit omitted, both produced 1000."}]
JSON
```

`export` includes the checks and the resolution. Answers to product questions go in `resolutions` and cannot settle verifier conflicts.

## 3. Finish and inspect

```sh
python3 -B scripts/workflow.py finish "$RUN_ID" <<'JSON'
{"status":"complete","coverage":"Coupon boundaries and caller","uncovered_areas":[],"stale":false}
JSON
```

At finish, supply `uncovered_areas` as a list of material gaps such as `["rollback after new writes","effective production settings"]`. Use `[]` when all planned risks have evidence. Use `partial` or `failed` with `gaps` when checks remain open or fail. Set `stale` to true if revisions changed and null if unknown. A stopped coordinator can leave a running record. Check it with `export` before retrying a write. Each batch commits entirely or rolls back. If the original review cannot resume, finish it with its actual gaps.

### Review statistics

`stats PROJECT` returns one `recovery` row per retried assignment. Join by `run_id` and `original`. Compare `retries`, `recovered` and observed retry tool calls, seconds and cost. Missing measurements stay unknown. `measured_attempts` counts attempts with tool-call data. `finish.turns` counts ordinary assignments. The worker totals include retries. Use `export RUN_ID` for the attempt chain, reasons, required checks and evidence.

On request after finish, `reflect` returns the updated project checklist. Use `export RUN_ID` for a full record or `stats PROJECT` for aggregates. The `learning` section of `stats` counts examples considered and applied per run. The `workflow` in `export` contains their source references. All commands return JSON. The [SQLite schema](../scripts/schema.sql) defines every field and link. Join by `run_id` plus `pass_id`, `defect_id`, or `question_id` within a round. Count unique defects from `findings`. Counting candidate or check rows instead inflates the total. In statistics, an empty comparisons array means unmeasured.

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
