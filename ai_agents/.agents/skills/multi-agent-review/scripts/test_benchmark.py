"""Offline tests for paired replay and scoring. Never contact a model or real review DB."""

import sqlite3
import tempfile
import unittest
from pathlib import Path

import benchmark
import features

REFERENCE = {
    "id": "minimum",
    "file": "checkout.py",
    "signals": [["minimum"], ["equality", "exactly", "equal to"]],
}
CASES = {"checkout": {"expected": [REFERENCE]}}
HIT = {
    "defect_id": "d1",
    "locations": "checkout.py:12",
    "trigger": "Subtotal exactly meets the minimum",
    "evidence": "1000 > 1000 is false",
    "impact": "Checkout blocked",
}


def trials(before, after, count=3):
    return [
        {
            "checkout": {
                "baseline": {"run_id": f"baseline-{i}", "findings": before},
                "candidate": {"run_id": f"candidate-{i}", "findings": after},
            }
        }
        for i in range(count)
    ]


class BenchmarkTests(unittest.TestCase):
    def test_scoring_requires_distinct_recorded_runs(self):
        pairs = trials([HIT], [HIT])
        with self.assertRaisesRegex(ValueError, "Duplicate run"):
            benchmark.compare(CASES, pairs[:1] * 3)
        candidate = pairs[0]["checkout"]["candidate"]
        candidate["run_id"] = pairs[1]["checkout"]["baseline"]["run_id"]
        with self.assertRaisesRegex(ValueError, "Duplicate run"):
            benchmark.compare(CASES, pairs)
        del candidate["run_id"]
        with self.assertRaisesRegex(ValueError, "Missing run"):
            benchmark.compare(CASES, pairs)

    def test_run_ids_cannot_be_blank_or_reused_across_cases(self):
        pair = trials([HIT], [HIT])[0]
        second = trials([HIT], [HIT])[0]["checkout"]
        pair["return"] = second
        cases = {**CASES, "return": CASES["checkout"]}
        second["baseline"]["run_id"] = " baseline-0 "
        with self.assertRaisesRegex(ValueError, "Duplicate run"):
            benchmark.compare(cases, [pair])
        second["baseline"]["run_id"] = " "
        with self.assertRaisesRegex(ValueError, "Missing run"):
            benchmark.compare(cases, [pair])

    def test_worker_cost_counts_each_matched_defect_once(self):
        pairs = trials([HIT], [HIT, HIT])
        for pair in pairs:
            pair["checkout"]["candidate"]["worker_usd"] = 0.25
        summary = benchmark.compare(CASES, pairs)["metrics"]
        self.assertEqual(summary["candidate"]["worker_usd_per_matched_defect"], 0.25)
        self.assertIsNone(summary["baseline"]["worker_usd_per_matched_defect"])

    def test_profiles_isolate_changes_and_ignore_disabled_paths_in_blind_mode(self):
        defaults = (benchmark.SKILL / "features.yaml").read_text()
        baseline = features.settings(defaults)
        for parent in ("user_scenario", "scenario_review"):
            inactive = {**baseline, parent: False}
            self.assertEqual(
                benchmark.blind_features(inactive, "medium"),
                benchmark.blind_features(
                    {
                        **inactive,
                        "single_change_scenario": False,
                        "behavior_inventory": False,
                    },
                    "medium",
                ),
            )
        for level, parent in (
            ("low", None),
            ("medium", "gap_discovery"),
            ("high", "scenario_coverage"),
        ):
            inactive = {**baseline, parent: False} if parent else baseline
            self.assertNotIn(
                "scenario_batching", benchmark.blind_features(inactive, level)
            )
        with tempfile.TemporaryDirectory() as temp:
            override = Path(temp) / "experiment.yaml"
            override.write_text("project_history: false\nsecond_verifier: false\n")
            candidate = features.settings(defaults, override)
            self.assertEqual(
                benchmark.blind_features(baseline, "medium"),
                benchmark.blind_features(candidate, "medium"),
            )
            self.assertEqual(
                benchmark.blind_features(baseline, "high")
                - benchmark.blind_features(candidate, "high"),
                {"second_verifier"},
            )
            override.write_text("rollback: false\nmixed_versions: false\n")
            checks = features.configuration("medium", override)
            self.assertEqual(
                benchmark.blind_features(baseline, "medium")
                - benchmark.blind_features(checks["features"], "medium"),
                {"rollback", "mixed_versions"},
            )
            self.assertTrue(baseline["rollback"])
            self.assertFalse(
                any("Rollback" in check for check in checks["planning_checks"])
            )

    def test_paraphrases_and_duplicate_reports_count_once(self):
        equivalent = dict(HIT, trigger="Equality at minimum")
        pairs = trials([HIT], [equivalent, equivalent])
        summary = benchmark.compare(CASES, pairs)
        self.assertEqual(summary["status"], "pass")
        self.assertEqual(summary["metrics"]["candidate"]["recall"], 1)
        self.assertIsNone(summary["metrics"]["candidate"]["worker_usd"])

    def test_inconclusive_for_noisy_or_missing_evidence(self):
        self.assertEqual(
            benchmark.compare(CASES, trials([HIT], [], count=1))["status"],
            "inconclusive",
        )
        self.assertEqual(
            benchmark.compare(CASES, trials([], []))["status"], "inconclusive"
        )
        unrelated = dict(HIT, locations="other.py:12")
        report = benchmark.compare(CASES, trials([HIT], [HIT, unrelated]))
        self.assertEqual(report["status"], "inconclusive")
        self.assertIsNone(report["metrics"]["candidate"]["precision"])

    def test_lost_defects_and_extra_false_alarms_block_promotion(self):
        lost = benchmark.compare(CASES, trials([HIT], []))
        self.assertEqual(lost["status"], "regression")
        self.assertEqual(lost["lost_cases"], [("checkout", "minimum")])
        false_alarm = dict(HIT, defect_id="noise", judgment=False)
        noise = benchmark.compare(CASES, trials([HIT], [HIT, false_alarm]))
        self.assertEqual(noise["metrics"]["candidate"]["precision"], 0.5)
        self.assertEqual(noise["status"], "regression")

    def test_only_fresh_blind_scoped_evidence_is_scored(self):
        case = {"project": "shop", "scope": "checkout", "base": "base", "head": "head"}
        with tempfile.TemporaryDirectory() as temp:
            data = Path(temp) / "reviews.sqlite3"
            with sqlite3.connect(data) as db:
                db.executescript((benchmark.SKILL / "scripts/schema.sql").read_text())
                db.executescript("""
                    INSERT INTO runs(run_id,project,subject,round,level,scope,base_sha,head_sha,
                        rules_revision,prior_findings_seen,status,stale)
                    VALUES ('r','shop','change',1,'low','checkout','base','head','rules',0,'complete',0);
                    INSERT INTO workflow(run_id,mode,phase) VALUES ('r','blind','decide');
                    INSERT INTO passes(run_id,pass_id,role,assignment,harness,requested_model)
                    VALUES ('r','finder','finder','limit','Codex','requested');
                    INSERT INTO results(run_id,pass_id,status,actual_model,cost_usd)
                    VALUES ('r','finder','complete','observed',0.25);
                    INSERT INTO candidates VALUES
                    ('r','c1','finder','d1','checkout.py:12','boundary'),
                    ('r','c2','finder','extra','other.py:1','cleanup');
                    INSERT INTO findings VALUES
                    ('r','d1','contract','in_scope','major','exactly minimum','blocked','proof','confirmed',1,0),
                    ('r','extra','other','out_of_scope','minor','x','y','z','confirmed',1,0);
                """)
                review = benchmark.report(data, case, "low")
                self.assertEqual(review["run_id"], "r")
                self.assertEqual(
                    [row["defect_id"] for row in review["findings"]], ["d1"]
                )
                self.assertEqual(review["workers"][0]["actual_model"], "observed")
                self.assertEqual(review["worker_usd"], 0.25)
                self.assertIsNone(review["scenario_coverage"])
                db.execute(
                    "UPDATE runs SET features=json_object('scenario_coverage',1,'revision_comparison',1)"
                )
                db.execute(
                    "INSERT INTO scenario_plans(run_id,scenario,priority) VALUES('r','check minimum',0)"
                )
                db.execute("""INSERT INTO scenario_checks(run_id,pass_id,scenario,action,initial_state,
                    expected,actual,base_actual,base_evidence,status,evidence,defect_id) VALUES
                    ('r','finder','check minimum','pay','{"amount":1000}',
                    '{"allowed":true}','{"allowed":false}','{"allowed":true}',
                    'checkout.py:11','failed','checkout.py:12','d1')""")
                db.commit()
                self.assertEqual(
                    benchmark.report(data, case, "low")["scenario_coverage"],
                    {"planned": 1, "checked": 1, "additional": 0, "paired_checked": 1},
                )
                db.execute(
                    "UPDATE runs SET features=json_object('scenario_coverage',1,'revision_comparison',0)"
                )
                db.commit()
                self.assertIsNone(
                    benchmark.report(data, case, "low")["scenario_coverage"][
                        "paired_checked"
                    ]
                )
                db.execute("UPDATE runs SET prior_findings_seen=1")
                db.commit()
                with self.assertRaisesRegex(ValueError, "exposed"):
                    benchmark.report(data, case, "low")

    def test_hidden_labels_and_later_fix_are_absent_from_snapshot(self):
        with tempfile.TemporaryDirectory() as temp:
            repo = Path(temp) / "history"
            target = Path(temp) / "snapshot"
            repo.mkdir()
            benchmark.git(repo, "init", "-q")
            commits = []
            for code in [
                "return x >= 1000",
                "return x > minimum",
                "return x >= minimum",
            ]:
                (repo / "checkout.py").write_text(code)
                benchmark.git(repo, "add", "checkout.py")
                benchmark.git(
                    repo,
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                    "-c",
                    "commit.gpgSign=false",
                    "commit",
                    "-qm",
                    "change",
                )
                commits.append(benchmark.revision(repo, "HEAD"))
            case = {
                "repo": str(repo),
                "base": commits[0],
                "head": commits[1],
                **CASES["checkout"],
            }
            benchmark.snapshot(case, target)
            self.assertEqual(benchmark.revision(target, "HEAD"), commits[1])
            self.assertIn(
                b"return x > minimum", benchmark.git(target, "diff", *commits[:2])
            )
            self.assertEqual(benchmark.git(target, "ls-files"), b"checkout.py\n")
            self.assertEqual(
                benchmark.git(
                    target,
                    "cat-file",
                    "--batch-check",
                    data=(commits[2] + "\n").encode(),
                ).split()[-1],
                b"missing",
            )


if __name__ == "__main__":
    unittest.main()
