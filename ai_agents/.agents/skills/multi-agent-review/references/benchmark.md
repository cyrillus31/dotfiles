# Test a review skill change

**Keep the change under review constant. Vary the skill version.** A regression means a new version loses an ability the old version had. The offline tests check scheduling and scoring. A live comparison checks what reviewers actually find.

## 1. Run the offline tests

From the skill directory in a Git checkout, use Python 3.10 or later with SQLite 3.37 or later and Node.js with `node:sqlite`.

```sh
node --test scripts/review.test.mjs
python3 -B scripts/test_benchmark.py
python3 -B scripts/test_workflow.py
```

The checkout example has a minimum of 1,000 cents. A subtotal of 1,000 must qualify. The changed code tests `subtotal > minimum`, so it rejects the order. The scorer accepts two different descriptions of the equality failure. It flags a simulated version that repeatedly misses it. These tests make no model calls.

### Measure the context budget

Use a local Python environment with `tiktoken` and a cached `o200k_base` vocabulary to enforce the 1,000-token limit on the full UTF-8 text of SKILL.md. Run the following command from the skill directory. Without a local tokenizer, tests still check the byte ceiling and prompt isolation. Token counts then remain unknown.

```sh
(cd scripts && python3 -B -c 'from pathlib import Path; import briefs; print(briefs.token_count(Path("../SKILL.md").read_text()))')
```

For a controlled comparison set `targeted_checks: false` on one side. That side gives every finder all enabled checks. The default sends only assigned checks. Compare `workers[].brief_tokens`, `instruction_tokens` and `peak_input_tokens` alongside detection and cost. These count different inputs. See `python3 -B scripts/workflow.py guide metrics`. Compare `deferred_history` on standard runs with the same prior records. Blind runs cannot test private history.

## 2. Prepare a private case set

Keep the cases, reference answers and results outside the checkout and review workspace. Use one entry per change. The sample below uses placeholders for the repository and Git commit IDs. Replace them with a local path and full IDs. Use the common ancestor as `base` and the revision before the fix as `head`.

```json
{
  "checkout-minimum": {
    "repo": "/path/to/shop",
    "project": "shop/checkout",
    "scope": "Apply the configured minimum to checkout. The minimum is inclusive.",
    "base": "FULL_BASE_COMMIT_ID",
    "head": "FULL_REVIEWED_COMMIT_ID",
    "expected": [{
      "id": "minimum",
      "file": "checkout.py",
      "description": "A subtotal equal to the minimum cannot check out.",
      "signals": [["minimum", "threshold"], ["equal", "exactly", "boundary"]]
    }]
  }
}
```

Use confirmed defects with an input and observable impact. Include clean changes with `"expected":[]` to measure false alarms. Keep some cases unseen until release. A case used to write instructions is a development case. Keep the scope free of expected answers and later review comments.

Run this preparation check with two trusted skill commits that support blind mode. It creates temporary copies of both code snapshots and skill versions. It does not launch Codex.

```sh
cases="${XDG_DATA_HOME:-$HOME/.local/share}/multi-agent-review/var/benchmarks/review-cases.json"
python3 -B scripts/benchmark.py "$cases" --baseline 8b9907c --candidate HEAD
```

## Compare feature combinations

The [feature list](../features.yaml) documents every switch. All switches default to `true`. For normal reviews, put only the changes in `$XDG_DATA_HOME/multi-agent-review/var/features.yaml`. The default path is `~/.local/share/multi-agent-review/var/features.yaml`. Remove an override to restore its default. Use a flat YAML mapping with unique names and lowercase booleans. Comments and blank lines are allowed. The recorder rejects unknown names and invalid values at startup.

For example, this private file disables two planning checks.

```yaml
rollback: false
mixed_versions: false
```

For a controlled comparison, keep the skill commit, cases, model and level fixed. The runner ignores normal private overrides. Each side starts from the defaults at its commit. Pass a separate file to either or both sides. This example compares the default configuration with two switches off. It creates a temporary file and runs the preparation check with no model calls.

```sh
experiment="$(mktemp)"
printf 'rollback: false\nmixed_versions: false\n' > "$experiment"
python3 -B scripts/benchmark.py "$cases" --baseline HEAD --candidate HEAD \
  --candidate-features "$experiment"
rm "$experiment"
```

For a live comparison, include the live arguments from section 3 before removing the file. Use `--baseline-features` to customize the other side. To separate two effects, run the default, each switch alone and both together on the same cases. Compare paired results against the same default. Inspect the recorded worker settings and elapsed seconds as well as the findings.

Blind reviews hide project notes, recurring focus and history. Test those switches in standard reviews with equivalent private history. A low budget has no flexible turns. Disabling separate verification also removes dedicated and correction turns. The runner rejects identical configurations on one commit and ignores these inactive differences. An enabled switch permits a check. Whether a particular change exercises that check depends on the change and the remaining budget.

## 3. Compare actual reports on request

Live runs consume model usage. Two cases × two versions × three trials launch **12 reviews**, each with its own worker budget. Use an approved Codex environment with native agents. Set `MODEL` to an available coordinator model ID. Use a new private output file for each comparison.

```sh
results="$(dirname "$cases")/paired-results.json"
python3 -B scripts/benchmark.py "$cases" --baseline 8b9907c --candidate HEAD \
  --live --model "${MODEL:?Set MODEL}" --level medium --runs 3 --output "$results"
```

The runner alternates which version goes first. Each review gets a fresh directory with just the two code revisions, a trusted skill copy and an empty review database. It checks the recorded rules hash, scope, revisions, blind mode, completion and working tree. It excludes later Git history and keeps the answer file out of the prompt. This is a control against accidental exposure. The local Codex process can still have access to other files. Use an isolated account for confidential evaluations.

The results file includes elapsed seconds, requested model settings, observed worker settings and context measurements when available. Check worker differences before attributing a change to the prompt. Blind runs exclude project history. Test history separately with a fixed set of earlier records.

To test paired scenario checks, compare the same release with `revision_comparison` on and off. Keep the available worker models, level and coordinator model fixed. Use `stats PROJECT` to compare coverage gaps across complete and partial runs. For complete benchmark runs, compare confirmed reference matches and cost. `scenario_coverage.paired_checked` counts paired checks when the flag is on and is null when it is off. Coverage counts depend on the cases each review plans. Keep known defects and negative controls fixed when comparing detection. Missing observed model versions stay null.

## 4. Interpret the result

Only confirmed, reported, in-scope findings count. The scorer matches the exact file and at least one term from every `signals` group, ignoring letter case. It counts each reference defect once per report. **A text match can still be wrong.** Inspect the trigger, effect and evidence before using a result for a release.

For zero or multiple matches, the scorer records an unresolved judgment. In the private results file under `trials` → case → version → `findings`, add `"judgment":"minimum"` for a verified match or `"judgment":false` for a verified false alarm. A human judgment overrides a text match. Leave genuinely new defects open until verified. Add valid new defects to the next case set and rerun both versions. The scorer rejects changed case sets when rescoring.

```sh
python3 -B scripts/benchmark.py "$cases" --score "$results"
```

| Output | Meaning across all cases and trials |
|---|---|
| `recall` | Known defects found divided by known defects presented. Unknown bugs are outside the denominator. |
| `precision` | Distinct matches divided by distinct matches plus confirmed false alarms. Missing when unresolved or no findings. |
| `worker_usd` | Sum of reported worker costs, excluding the coordinator. Missing if any worker cost is unknown. |
| `worker_usd_per_matched_defect` | Measured worker cost divided by distinct reference matches per report, summed across trials. Missing for unknown costs, unresolved judgments or zero matches. |
| `seconds` | Total elapsed review time per side across all cases and trials. |
| `lost_cases` | Defects the baseline found in more than half its trials and the candidate missed every time. |

Each review must have a distinct recorded `run_id` across cases, versions and trials. The scorer exits 2 for a missing or repeated ID. This includes older files without IDs. Keep them as historical evidence. Never invent IDs to rescore them. Distinct IDs detect copied records but cannot prove independent model behavior.

**Release rule.** Use a scored run to check a change. Exit 2 means incomplete or inconclusive, including fewer than three paired trials, unresolved judgments or both versions missing all known defects. Exit 1 means regression if recall or precision fell, a case was lost, or new false alarms appeared with no baseline precision. Exit 0 on scoring means no regression detected under these rules. A preparation check also exits 0 on success and reports `model_calls: 0`. It gives no quality verdict.

Require a complete scored run and inspect the evidence before claiming an improvement. Three trials are a local minimum. Small differences can be ordinary variation. See the [evidence and decision record](evidence.md) for sources and limits.

## Check caller outcomes

For a 0.9.0 control, disable `outcome_contract`, `recheck_success`, `interaction_parity`, `design_review` and `base_rules`. Keep the same user requirements, pinned revisions, model and budgets. Record differences in scenario setup. Include negative controls for a visible refusal, unchanged control positions and a documented module. Check that passing cases have independent evidence for their expected outcome. Report changes to coverage separately from discovery. Treat a replay on the motivating change as a diagnostic. Test on unseen changes before claiming general improvement.

## Check High review coverage

For a 0.8.0 control on the same code, disable `technical_specialties`, `alternate_states` and `round_profiles`. Keep the same pinned changes, caller context, model and worker limits. With explicit approval, run three blind rounds per configuration using `series_round` 1 through 3. Keep reference comments private until all reports are frozen. Count each confirmed cause and effect once across the three rounds. Record incorrect claims, partial cases, elapsed time, tokens and worker count.

For the six known review cases, the proposed target is five distinct matches including both SQL cases, within 24 workers per configuration. This is a development check. Use unrelated changes with independently verified defects to evaluate general detection. Compare false positives and coverage before attributing any gain to the new profiles.

### Measure assignment recovery

Compare all four combinations of `flexible_limits` and `assignment_recovery` on identical assignments, revisions, models and effort. Omit `required_checks` when recovery is off and retain the requirements in the assignment. Compare completion, confirmed reference matches, incomplete assignments, retries, elapsed time and measured cost. Count all attempts. Report missing measurements separately. A higher completion rate alone does not establish better defect detection.
