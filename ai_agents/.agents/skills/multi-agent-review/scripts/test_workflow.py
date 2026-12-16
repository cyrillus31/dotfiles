"""Exercise the coordinator interface using a private temporary recorder."""

import json
import os
import subprocess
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

    def start(self, level="medium", mode="standard", settings="", **refs):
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
                **refs,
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

    def test_partial_finder_keeps_evidence_but_cannot_complete(self):
        self.start()
        self.call("plan", {"assignments": ["edit", "restore"]})
        claim = {
            "defect_id": "lost",
            "location": "form:1",
            "claim": "edit loses quantity",
        }
        coverage = self.call(
            "submit",
            [
                self.result("initial-1", candidates=[claim]),
                self.result("initial-2", status="partial", gaps="restore unavailable"),
            ],
        )
        self.assertEqual(coverage["partial_finders"], ["initial-2"])
        verification = self.call("next", {"gaps": []})
        self.assertEqual(verification["phase"], "verify")
        self.assertIn("edit loses quantity", verification["dispatch"][0]["prompt"])
        check = {
            "defect_id": "lost",
            "method": "trace",
            "verdict": "confirmed",
            "evidence": "write omits quantity",
        }
        self.call("submit", [self.result("verify-1", checks=[check])])
        self.assertEqual(self.call("next")["phase"], "decide")
        self.call(
            "record",
            [
                {
                    "table": "findings",
                    "defect_id": "lost",
                    "category": "state",
                    "severity": "major",
                    "scope_status": "in_scope",
                    "trigger": "edit",
                    "impact": "lost quantity",
                    "evidence": "write omits quantity",
                    "verdict": "confirmed",
                    "reported": True,
                }
            ],
        )
        with self.assertRaisesRegex(ValueError, "Incomplete passes"):
            self.call(
                "finish",
                {
                    "status": "complete",
                    "coverage": "edit",
                    "stale": False,
                    "uncovered_areas": [],
                },
            )
        self.call(
            "finish",
            {
                "status": "partial",
                "gaps": "restore unavailable",
                "uncovered_areas": ["restore"],
            },
        )
        self.assertEqual(self.call("export")["findings"][0]["verdict"], "confirmed")

    def test_incomplete_work_without_usable_evidence_stops(self):
        claim = {"defect_id": "lost", "location": "form:1", "claim": "lost quantity"}
        for settings, changes in [
            ("verify_partial_finders: false", {}),
            ("independent_verification: false", {}),
            ("", {"status": "failed"}),
            ("", {"worker_id": None}),
            ("", {"gaps": None}),
            ("", {"candidates": []}),
        ]:
            with self.subTest(settings=settings, changes=changes):
                self.start(level="low", settings=settings)
                self.call("plan", {"assignments": ["review edit"]})
                response = self.call(
                    "submit",
                    [
                        {
                            **self.result(
                                "initial-1",
                                status="partial",
                                gaps="restore",
                                candidates=[claim],
                            ),
                            **changes,
                        }
                    ],
                )
                self.assertEqual(response["phase"], "partial")
                self.assertFalse(response["dispatch"])

    def test_pinned_signals_only_reach_the_assigned_finder(self):
        repo = self.var / "sample"
        repo.mkdir()

        def git(*args):
            return subprocess.check_output(
                [
                    "git",
                    "-C",
                    repo,
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                    "-c",
                    "commit.gpgSign=false",
                    *args,
                ],
                text=True,
            ).strip()

        git("init", "-q")
        (repo / "old.spec.ts").write_text("await page.reload();\n")
        git("add", ".")
        git("commit", "-qm", "base")
        base = git("rev-parse", "HEAD")
        (repo / "old.spec.ts").unlink()
        (repo / "test_cart.py").write_text("from cart import _fixture\n")
        (repo / "cart.ts").write_text("await page.reload();\n")
        git("add", ".")
        git("commit", "-qm", "no signals")
        before = git("rev-parse", "HEAD")
        (repo / "checkout.spec.ts").write_text(
            "await view.reload();\nawait view.reload();\n"
        )
        (repo / "cart.py").write_text(
            'from totals import _private_value\nupdate(\n    **({"tax": tax} if tax else {}),\n)\n'
        )
        git("add", ".")
        git("commit", "-qm", "signals")
        head = git("rev-parse", "HEAD")
        (repo / "cart.py").unlink()
        patterns = briefs.SIGNALS.keys() - {"user_scenario"}
        flags = dict.fromkeys([*briefs.SIGNALS, "test_quality"], True)
        self.assertEqual(
            workflow.diff_signals(
                str(repo), {"base_sha": base, "head_sha": before}, flags
            ),
            [],
        )
        refs = {"base_sha": before, "head_sha": head}
        for name in patterns:
            self.assertEqual(
                workflow.diff_signals(str(repo), refs, {**flags, name: False}),
                sorted(patterns - {name}),
            )
        self.assertNotIn(
            "test_reload",
            workflow.diff_signals(str(repo), refs, {**flags, "test_quality": False}),
        )
        self.start(mode="blind", **refs)
        response = self.call(
            "plan", {"assignments": ["ordinary edit", "quality"], "source": str(repo)}
        )
        first, second = [j["prompt"] for j in response["dispatch"]]
        self.assertEqual(response["diff_signals"], sorted(patterns))
        self.assertIn("one ordinary action", first)
        self.assertNotIn("one ordinary action", second)
        for cue in (briefs.SIGNALS[key] for key in patterns):
            self.assertNotIn(cue, first)
            self.assertEqual(second.count(cue), 1)
        export = self.call("export")
        self.assertNotIn("_private_value", json.dumps(export))
        metrics = export["brief_metrics"]
        self.assertEqual(json.loads(metrics[0]["applied_signals"]), ["user_scenario"])
        self.assertEqual(json.loads(metrics[1]["applied_signals"]), sorted(patterns))
        self.start(level="low", settings="user_scenario: false", **refs)
        brief = self.call("plan", {"assignments": ["edit"], "source": str(repo)})[
            "dispatch"
        ][0]["prompt"]
        self.assertNotIn("one ordinary action", brief)
        self.assertIn(briefs.SIGNALS["test_reload"], brief)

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
