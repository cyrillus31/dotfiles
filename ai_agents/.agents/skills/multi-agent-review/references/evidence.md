# Why this review skill works this way

**Decision to test** — Can one bounded review catch more confirmed defects before a human opens the change? The skill gives fresh reviewers different assignments, checks each claim and records missed defects. A comparison on ten historical changes found no improvement in matching reported behavior problems. Each version ran once per change. Most reports had incomplete coverage.

| Review metadata | Value |
|---|---|
| First numbered release | [0.1.0](#release-history) · pilot |
| Audience | Engineering leads and maintainers |
| Sources checked | 2026-12-16. Repository links below identify the revisions examined. |
| Unit of work | One read-only review of a fixed change and its requirements |
| Outcome | Confirmed defects within scope. Record decisions and optional improvements separately. |
| Evidence status | Public methods, a local observation and design choices. The cited teams have not evaluated this skill. |
| Reproduction | [Benchmark procedure](benchmark.md) · [Recording protocol](review-record.md) · [Review instructions](../SKILL.md) |

## 1. What other teams actually use

| Source and evidence type | Published practice | What we use and where |
|---|---|---|
| Google, [Elephant and Goldfish review design](https://github.com/google/elephant-goldfish-model/blob/9e9b7175c6f0ec0eaa4650d87530375bd3d6aba8/docs/designs/review.md) · public design | Fresh specialists review a design without the author's conversation. | In [SKILL.md](../SKILL.md), the coordinator keeps history (Elephant). Every finder and verifier starts fresh (Goldfish). Business rules and code quality are assignments. Either can go to a Goldfish. Applying this design to code is our adaptation. |
| Anthropic, [code-review plugin](https://github.com/anthropics/claude-plugins-official/blob/2495147df4e7bba2ecf3365c8ddd2a5e0e3bf7c5/plugins/code-review/commands/code-review.md#L36-L58) · [version 1.0.1](https://github.com/anthropics/claude-plugins-official/blob/2495147df4e7bba2ecf3365c8ddd2a5e0e3bf7c5/plugins/code-review/.claude-plugin/plugin.json) | Four parallel reviewers split rule checks and bug detection. Separate agents validate bug claims. | [workflow.py](../scripts/workflow.py) reserves general verification for all finder claims. Spare turns give a fresh verifier one consequential claim each. [review.mjs](../scripts/review.mjs) requires that verifier's confirmation. We use no plugin code. |
| Anthropic, [managed Code Review](https://code.claude.com/docs/en/code-review) · product documentation | The service checks, combines and ranks findings before posting them. | Group reports by defect and show the highest impact first. The public plugin and hosted service are separate products. Our report stays private. |
| Google, [engineering review practices](https://google.github.io/eng-practices/review/reviewer/looking-for.html) · reviewer guidance | Examine unnecessary complexity and whether tests would detect a failure. | Require a concrete maintenance cost for a simplification. Ask which test would fail. Separate optional work from blocking defects. |
| GitHub, [ReviewBench methodology](https://github.com/review-bench/ReviewBench/blob/e8321ec0d744cc948464129c46fb746b82225106/docs/METHODOLOGY.md) · open benchmark | Compare findings with reviewed reference defects. A valid additional finding can expose an incomplete reference set. | [benchmark.py](../scripts/benchmark.py) counts distinct known defects and leaves unmatched claims open for judgment. Our small local test uses different matching rules. Its scores cannot be compared with ReviewBench scores. |
| Anthropic, [evaluating agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents) · engineering guide | Repeat trials because outputs vary. Evaluate outcomes and keep regression cases. | Run the same cases on both versions. Check whether the report identifies the failure even when the words change. |

## 2. What the research and local evidence support

**Fixed inputs.** Jimenez et al., [SWE-bench](https://arxiv.org/abs/2310.06770), pair real issues with repository revisions and test repairs. We borrow the idea of a fixed historical starting point. Our task is finding a defect. SWE-bench measures fixing one.

**Context size.** Kumar, [SWE-PRBench](https://arxiv.org/abs/2603.26130), reports lower detection with more supplied context in the tested configurations. The study changed the content as well as its length. It cannot establish an ideal token count for our projects. Record actual input tokens, the model's context limit and missing measurements separately. Compare identical cases before changing the brief.

**Local observation.** In five reviews of one unchanged multi-repository change, later triage retained 15 distinct issues for action. The rounds first surfaced 6, 3, 3, 3 and 0 of them. The first round found 6 of those 15. This is a share of the issues seen across five rounds. We do not know the total number of defects. The runs did not isolate model choice, context or instructions. This observation motivated separate coverage assignments and a check for missed scenarios.

## 3. Which choices are ours

| Choice | Reason | Evidence that would change it |
|---|---|---|
| One round. At most 2, 4 or 8 worker turns. Keep model preferences in [budgets.json](../scripts/budgets.json). | Limit cost and reserve independent checks. A missed area and an extra check compete for spare turns. | Compare additional confirmed defects, false alarms, elapsed time and measured cost for each level. |
| Python schedules work. Codex starts agents. A local SQLite file stores results. | Make limits and review stages testable. Keep project history private. | Change the storage or execution model if multiple machines need to share records. |
| Prefer the same file, then directory, then repository in [history.py](../scripts/history.py). Hide history during blind tests. | A nearby past failure can suggest a check. It cannot confirm a current defect. | Compare standard reviews with and without those hints on unseen cases. Blind replay alone cannot measure this feature. |
| Review only. Keep product decisions open and separate optional work. | The author controls scope and changes. | Require explicit team authorization before changing the review boundary. |
| Assign relevant deployment risks within the existing budget. | A change can work on a fully upgraded system and fail during rollout. | Check whether later reviews still find defects in deployment steps that nobody checked. |
| Require a documented resolution for opposing verifier verdicts. | A final verdict alone cannot explain which test conditions caused the disagreement. | Compare the recorded reasons and evidence with later independent decisions on disputed findings. |
| Limit core instructions to 1,000 `o200k_base` tokens. Generate prompts in [briefs.py](../scripts/briefs.py). | The coordinator needs the current decision. Each worker needs its own scope, evidence and task. The limit is a local design choice. | Check prompt sizes, missed defects and false alarms with targeted checks enabled and disabled on the same revisions. |
| Pin a [feature configuration](../features.yaml) at the start of each review. | Changing several rules at once makes it hard to identify which rule helped. | Compare one switch at a time, then test combinations on the same cases. |
| Derive the caller outcome before reading the change. Recheck a passing goal when a High turn remains. | A correct trace can validate an incomplete expectation. [Protocol](review-record.md#compare-pinned-revisions) | Check independent discovery, missed effects and false alarms with the [same input](benchmark.md#check-caller-outcomes). |
| At least three paired trials and a conservative [regression rule](benchmark.md). | Catch obvious losses while the case set is small. | Revisit thresholds after measuring variation between repeated runs of the same version. |

## Release history

**0.12.0** — 2026-12-22. All worker roles prefer Astra 6.3. Low and Medium use medium effort. High uses high effort. The only fallback is Sol 6.2 High. This replaces role-based model selection and the High Sol pin. Existing private overrides for those two switches no longer affect dispatch. The scheduler tests cover exact model IDs, effort, retry, verification and unavailable models. Review quality has not been benchmarked for this change.

**0.11.0** — 2026-12-21. Four partial reviews exposed unfinished assignments and unused capacity. Workers can continue while making progress. The scheduler gives each unfinished assignment up to two fresh attempts outside the normal turn budget. This limit is a local cost control. The recorder keeps every attempt, checks evidence for named requirements and uses the latest attempt for completion. [Offline tests](../scripts/test_workflow.py) simulate early exit, partial inspection, skipped requirements and exhausted calls. Live detection and cost effects remain unmeasured.

**0.10.1** — 2026-12-17. The recorder also accepts an optional basis on an additional scenario a finder derives independently. The 0.10.0 recorder rejected that field outside the planned goals. The workflow test submits planned and independent evidence together and verifies the exported source. Worker prompts and budgets are unchanged.

**0.10.0** — 2026-12-17. A private review treated an intermediate state as success. Paired scenarios can now pin a caller goal and require its basis. A spare High finder independently checks one passing goal. Targeted prompts compare control positions, existing owners and trusted repository rules. The worker limit stays fixed. [Offline tests](../scripts/test_workflow.py) cover independent checks, evidence and disabled settings. [Benchmark controls](benchmark.md#check-caller-outcomes) describe the comparison.

**0.9.0** — In a private replay, three High rounds missed the same resource and state problems. Four High finders now check caller outcomes, resource costs, data lifecycle and equivalent operations. The first finder checks one changed starting field or cites a constraint. A spare finder receives the blocked input without the prior conclusion. Requested repeats vary the priority by position in the series. The worker limits stay fixed. See the [recording rules](review-record.md#scenario-evidence) and [evaluation plan](benchmark.md#check-high-review-coverage). Offline tests check routing and evidence requirements. The effect on defect detection is unmeasured.

**0.8.0** — `revision_comparison` routes ranked starting states and actions to the initial finders. The recorder requires evidence from both pinned revisions for a checked case. Unchecked cases still go through the existing gap scheduler. `high_sol_only` requests `gpt-6.2-sol` for every high-profile worker. Statistics include requested models and observed model versions per run. Cases with missing evidence stay open. Worker limits stay fixed. See the [comparison protocol](review-record.md#compare-pinned-revisions) and [benchmark controls](benchmark.md#compare-feature-combinations).

The release passed 30 Python tests and 34 recorder tests. Two high-effort workers traced a synthetic change on both revisions. One found a color reset when the caller reused the current name. The other checked that changing the name preserved the color. The recorder accepted both paired cases. The results establish the evidence flow on that sample. Live merge request coverage and recall remain unmeasured for this release.

**0.7.2** — `behavior_inventory` asks reviewers to check distinct effects before tracing one in detail. `scenario_batching` assigns up to three uncovered actions per spare reviewer and reserves the same verification budget. A draft that required two branches for one action left less room for other changes in a small trial. We dropped it.

In six synthetic changes, 0.7.2 recorded evidence for 39 of 39 planned actions. Version 0.7.1 covered 21 of 22. Both used 23 worker turns and surfaced all 19 planted behavior changes, including open product decisions. Confirmed in-scope matches were 16 and 17 respectively. The plans differed and each configuration ran once per change. These results support broader recorded coverage. They do not establish better defect detection. On five historical changes the candidate checked 20 of 25 planned actions and matched none of 13 reviewer-reported behavior issues. All five reviews were partial. Keep human review. See the [scenario controls](review-record.md#scenario-evidence).

**0.7.1** — A second edit can hide the effect of the first. With `single_change_scenario` on, the assigned finder checks the result after one change, before any corrective action. The worker budget stays fixed. The benchmark records run IDs and rejects missing or repeated IDs. Copying one pair three times could produce a false pass. The scoring fix has a regression test. The new prompt missed two technical issues that both earlier versions found in the same small comparison. One attempt per change cannot establish the cause. Keep human review.

**0.7.0** — One reviewer can derive a user action independently and check concrete values that should change or stay fixed. The coordinator records [scenario evidence](review-record.md#scenario-evidence). The scheduler routes uncovered actions to spare discovery turns. The recorder keeps uncovered reviews partial. Three separate switches control these behaviors. Worker and tool limits stay fixed. Coverage measures recorded checks. A higher detection rate needs a separate comparison on unseen changes.

**0.6.0** — A private replay showed that one partial finder could prevent verification of another finder’s claim. The [scheduler](../scripts/workflow.py) can send existing claims to the reserved verifier while the round stays partial. One finder traces an ordinary action. Added test reloads, private imports and conditional keyword arguments trigger focused questions on pinned diffs. Each behavior has a separate [switch](../features.yaml). No worker budget changed. The replay informed the design. Measure detection on unseen changes before claiming improvement.

**0.5.0** — The [Python scheduler](../scripts/workflow.py) records worker batches, advances the review and returns scoped prompts. Finders receive only selected checks. The coordinator can request a single prior lesson, note path or help section. [Prompt measurements](benchmark.md#measure-the-context-budget) separate generated instructions from observed input. Budget levels are unchanged.

**0.4.0** — Added default-on switches for review planning, worker selection, history, verification and reporting. Each run records its settings and worker budget. The [benchmark](benchmark.md#compare-feature-combinations) can compare two configurations of the same revision and report time, cost and review quality.

**0.3.0** — The recorder blocks completion when opposing verifier verdicts lack a coordinator decision, reason or supporting evidence. Unresolved reviews remain partial. The export preserves both checks and the decision.

**0.2.0** — Added a planning checklist for migration order, rollback, mixed versions and effective production settings. The coordinator assigns each material risk or records a coverage gap.

**0.1.0** — First numbered pilot. Includes bounded discovery, independent checks, project history and paired replay. Earlier runs retain their original rules hash and have no release number.

For each release, set `metadata.version` in [SKILL.md](../SKILL.md) and log the improvements here, newest first. Use `major.minor.patch`. Increase the major number for incompatible interfaces, minor for new review behavior and patch for compatible corrections. Tag the tested commit as `multi-agent-review-vX.Y.Z`. A version identifies a release. The rules hash distinguishes local edits within a release.

**Maintenance rule.** When the design changes, update the affected row, its source and its test in the same change. Give new optional behaviors a default-on flag. Check both states. Record the check date. For a measured claim, include both skill revisions, feature settings, case count, trial count, model settings and unresolved judgments. Keep private examples and review records outside this repository.

**What would justify wider use?** On changes held back from development, compare first-round detection, false alarms and cost. Then freeze the skill's report before an independent human review of the same revision. Count additional confirmed defects by severity. These sources justify a pilot. Replacing peer review needs separate evidence.
