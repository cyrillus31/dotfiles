# Test a review skill change

**Keep the change under review constant. Vary the skill version.** A regression means a new version loses an ability the old version had. The offline tests check scheduling and scoring. A live comparison checks what reviewers actually find.

## 1. Run the offline tests

From the skill directory in a Git checkout, use Python 3.10 or later with SQLite 3.37 or later and Node.js with `node:sqlite`.

```sh
node --test scripts/review.test.mjs
python3 -B scripts/test_benchmark.py
```

The checkout example has a minimum of 1,000 cents. A subtotal of 1,000 must qualify. The changed code tests `subtotal > minimum`, so it rejects the order. The scorer accepts two different descriptions of the equality failure. It flags a simulated version that repeatedly misses it. These tests make no model calls.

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

## 3. Compare actual reports on request

Live runs consume model usage. Two cases × two versions × three trials launch **12 reviews**, each with its own worker budget. Use an approved Codex environment with native agents. Set `MODEL` to an available coordinator model ID. Use a new private output file for each comparison.

```sh
results="$(dirname "$cases")/paired-results.json"
python3 -B scripts/benchmark.py "$cases" --baseline 8b9907c --candidate HEAD \
  --live --model "${MODEL:?Set MODEL}" --level medium --runs 3 --output "$results"
```

The runner alternates which version goes first. Each review gets a fresh directory with just the two code revisions, a trusted skill copy and an empty review database. It checks the recorded rules hash, scope, revisions, blind mode, completion and working tree. It excludes later Git history and keeps the answer file out of the prompt. This is a control against accidental exposure. The local Codex process can still have access to other files. Use an isolated account for confidential evaluations.

The results file includes elapsed seconds, requested model settings, observed worker settings and context measurements when available. Check worker differences before attributing a change to the prompt. Blind runs exclude project history. Test history separately with a fixed set of earlier records.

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
| `lost_cases` | Defects the baseline found in more than half its trials and the candidate missed every time. |

**Release rule.** Use a scored run to check a change. Exit 2 means incomplete or inconclusive, including fewer than three paired trials, unresolved judgments or both versions missing all known defects. Exit 1 means regression if recall or precision fell, a case was lost, or new false alarms appeared with no baseline precision. Exit 0 on scoring means no regression detected under these rules. A preparation check also exits 0 on success and reports `model_calls: 0`. It gives no quality verdict.

Require a complete scored run and inspect the evidence before claiming an improvement. Three trials are a local minimum. Small differences can be ordinary variation. See the [evidence and decision record](evidence.md) for sources and limits.
