"""Exercise the coordinator interface using a private temporary recorder."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import briefs
import workflow
from features import CHECKS, ROOT


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.var = Path(folder.name) / "multi-agent-review/var"
        self.var.mkdir(parents=True)
        env = patch.dict(os.environ, XDG_DATA_HOME=folder.name)
        env.start()
        self.addCleanup(env.stop)

    def start(self, level="medium", mode="standard", settings=""):
        (self.var / "features.yaml").write_text(settings)
        info = workflow.run(
            "start",
            None,
            {
                "project": "example/change",
                "subject": "branch:change",
                "scope": "Preserve existing records",
                "level": level,
                "mode": mode,
                "base_sha": "aaa",
                "head_sha": "bbb",
            },
        )
        self.run_id = info["run_id"]
        return info

    def call(self, command, payload=None):
        return workflow.run(command, self.run_id, {} if payload is None else payload)

    @staticmethod
    def result(pass_id, **rows):
        return {
            "pass_id": pass_id,
            "worker_id": "worker-" + pass_id,
            "status": "complete",
            "coverage": "observed",
            **rows,
        }

    def test_core_budget_and_scoped_help(self):
        text = (ROOT / "SKILL.md").read_text()
        self.assertLess(len(text.encode()), 5000)
        if briefs.tokenizer():
            self.assertLess(briefs.token_count(text), 1000)
        self.assertIn("verdict_resolutions", workflow.guide("conflict"))
        self.assertNotIn("project history", workflow.guide("conflict"))
        for key in (
            "start",
            "plan",
            "coverage",
            "decide",
            "finish",
            "feedback",
            "settings",
        ):
            self.assertTrue(workflow.guide(key).startswith("##"))

    def test_isolation_disabled_checks_and_dedicated_verification(self):
        start = self.start(
            settings="mixed_versions: false\nout_of_scope_suggestions: false"
        )
        self.assertNotIn("mixed_versions", start["planning_checks"])
        plan = self.call(
            "plan",
            {
                "assignments": ["first area", "second area"],
                "checks": {
                    "initial-1": ["rollback", "mixed_versions"],
                    "initial-2": ["test_quality"],
                },
            },
        )
        first, second = (job["prompt"] for job in plan["dispatch"])
        self.assertIn(CHECKS["rollback"], first)
        self.assertNotIn("second area", first)
        self.assertNotIn(CHECKS["test_quality"], first)
        self.assertIn(CHECKS["test_quality"], second)
        self.assertNotIn(CHECKS["rollback"], second)
        self.assertNotIn("OUT OF SCOPE", first + second)
        self.assertNotIn(CHECKS["mixed_versions"], first + second)
        one = {"defect_id": "one", "location": "a:1", "claim": "missing record"}
        two = {"defect_id": "two", "location": "b:2", "claim": "duplicate record"}
        pending = self.call("submit", [self.result("initial-1", candidates=[one])])
        self.assertEqual(pending["pending"], ["initial-2"])
        coverage = self.call(
            "submit", [self.result("initial-2", candidates=[one, two])]
        )
        self.assertEqual(coverage["phase"], "coverage")
        verify = self.call("next", {"gaps": []})["dispatch"][0]["prompt"]
        self.assertEqual(verify.count("missing record"), 1)
        self.assertIn("duplicate record", verify)
        self.assertNotIn("worker-initial", verify)
        self.assertNotIn(CHECKS["rollback"], verify)
        checks = [
            {
                "defect_id": key,
                "method": "trace",
                "verdict": "confirmed",
                "evidence": "private verdict evidence",
            }
            for key in ("one", "two")
        ]
        options = self.call("submit", [self.result("verify-1", checks=checks)])
        self.assertIn("priority", options["next_options"])
        dedicated = self.call("next", {"priority": ["one"]})["dispatch"][0]["prompt"]
        self.assertIn("missing record", dedicated)
        self.assertNotIn("duplicate record", dedicated)
        self.assertNotIn("private verdict evidence", dedicated)
        decision = self.call(
            "submit",
            [
                self.result(
                    "correction-1", checks=[{**checks[0], "verdict": "rejected"}]
                )
            ],
        )
        self.assertEqual(decision["conflicts"], ["one"])
        metrics = {row["pass_id"]: row for row in self.call("export")["brief_metrics"]}
        self.assertEqual(metrics["initial-1"]["brief_bytes"], len(first.encode()))
        self.assertEqual(
            metrics["initial-1"]["brief_tokens"], briefs.token_count(first)
        )
        self.assertEqual(len(metrics), 4)

    def test_disabled_targeting_and_gap_auto_advance(self):
        self.start(settings="targeted_checks: false\nrollback: false")
        jobs = self.call("plan", {"assignments": ["one", "two"]})["dispatch"]
        for job in jobs:
            self.assertIn(CHECKS["production_settings"], job["prompt"])
            self.assertNotIn(CHECKS["rollback"], job["prompt"])
        self.call("submit", [self.result(job["pass_id"]) for job in jobs])
        self.assertEqual(self.call("next", {"gaps": ["existing data"]})["phase"], "gap")
        verify = self.call("submit", [self.result("gap-1")])
        self.assertEqual(verify["phase"], "verify")
        self.assertIn("No claims yet", verify["dispatch"][0]["prompt"])
        self.assertEqual(
            self.call("submit", [self.result("verify-1")])["phase"], "decide"
        )
        self.assertEqual(
            self.call(
                "finish",
                {
                    "status": "complete",
                    "coverage": "reviewed",
                    "stale": False,
                    "uncovered_areas": [],
                },
            )["turns"],
            4,
        )

    def test_history_and_private_notes_are_selected_on_demand_and_blind_runs_hide_both(
        self,
    ):
        (self.var / "projects.json").write_text(
            json.dumps(
                [{"projects": ["example/change"], "notes": {"design": "/private/note"}}]
            )
        )
        info = self.start(level="low")
        self.assertEqual(info["notes"], ["design"])
        self.assertNotIn("/private/note", json.dumps(info))
        self.assertEqual(
            self.call("notes", {"label": "design"})["path"], "/private/note"
        )
        self.call(
            "finish",
            {
                "status": "partial",
                "stale": False,
                "gaps": "missing fixture",
                "uncovered_areas": ["private scenario"],
            },
        )
        for mode, settings in [
            ("standard", ""),
            ("standard", "deferred_history: false"),
            ("blind", ""),
        ]:
            self.start(level="low", mode=mode, settings=settings)
            self.call("plan", {"assignments": ["check state"]})
            review = self.call("submit", [self.result("initial-1")])
            if mode == "blind":
                self.assertEqual(review["coordinator_only"], [])
                for operation, payload in [
                    ("lookup", {"index": 0}),
                    ("notes", {"label": "design"}),
                ]:
                    with self.assertRaisesRegex(ValueError, "unavailable"):
                        self.call(operation, payload)
            else:
                self.assertEqual(
                    "private scenario" in json.dumps(review), bool(settings)
                )
                self.assertEqual(
                    self.call("lookup", {"index": 0})["coordinator_only"]["scenario"],
                    "private scenario",
                )
            job = self.call("next", {"gaps": []})["dispatch"][0]
            self.assertNotIn("private scenario", job["prompt"])


if __name__ == "__main__":
    unittest.main()
