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
        if command == "plan":
            payload = {"scenarios": [], **payload}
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

    def test_outcome_recheck_is_blind_and_preserves_verifier_budget(self):
        for enabled in (True, False):
            self.start(
                "high",
                "blind",
                base_sha="a" * 40,
                head_sha="b" * 40,
                settings="recheck_success: " + str(enabled).lower(),
            )
            case = {
                "scenario": "resume export",
                "initial_state": {"jobs": 0},
                "action": "start export then reconnect",
                "goal": "obtain the requested file",
            }
            jobs = self.call(
                "plan",
                {
                    "assignments": ["read", "cost", "cleanup", "compare"],
                    "checks": {"initial-2": ["simplification"]},
                    "scenarios": [case],
                },
            )["dispatch"]
            for signal, owner in [
                ("base_rules", 1),
                ("design_review", 1),
                ("interaction_parity", 3),
            ]:
                self.assertEqual(
                    [
                        i
                        for i, j in enumerate(jobs)
                        if briefs.SIGNALS[signal] in j["prompt"]
                    ],
                    [owner],
                )
            self.assertIn(briefs.SIGNALS["outcome_contract"], jobs[0]["prompt"])
            observed = {
                "scenario": case["scenario"],
                "initial_state": case["initial_state"],
                "action": case["action"],
                "status": "passed",
                "expected": {"ready": True},
                "actual": {"ready": True},
                "base_actual": {"ready": False},
                "base_evidence": "base blocks at entry",
                "evidence": "head writes file",
            }
            rows = [
                self.result(
                    "initial-1",
                    scenarios=[observed],
                    alternate_na="single fixed fixture",
                ),
                self.result(
                    "initial-2",
                    check_evidence={"simplification": "file:1 shared owner"},
                ),
                *[self.result(f"initial-{i}") for i in range(3, 5)],
            ]
            with self.assertRaisesRegex(ValueError, "basis"):
                self.call("submit", rows)
            observed["basis"] = "private first assessment"
            rows[1]["scenarios"] = [
                dict(
                    observed,
                    scenario="retry export",
                    basis="independent retry contract",
                )
            ]
            self.call("submit", rows)
            saved = self.call("export")["scenario_checks"]
            retry = next(row for row in saved if row["scenario"] == "retry export")
            self.assertIn("independent retry contract", retry["evidence"])
            wave = self.call("next")
            if enabled:
                self.assertEqual(wave["phase"], "gap")
                (job,) = wave["dispatch"]
                self.assertEqual(job["scenario_cases"], [case])
                self.assertIn(briefs.SIGNALS["recheck_success"], job["prompt"])
                self.assertNotIn(observed["evidence"], job["prompt"])
                self.assertNotIn(observed["basis"], job["prompt"])
                failed = dict(
                    observed,
                    basis="export contract",
                    status="failed",
                    defect_id="lost",
                    actual={"ready": False},
                    evidence="temporary file removed",
                )
                wave = self.call(
                    "submit",
                    [
                        self.result(
                            "gap-1",
                            scenarios=[failed],
                            candidates=[
                                {
                                    "defect_id": "lost",
                                    "location": "export.py:8",
                                    "claim": "No file after reconnect",
                                }
                            ],
                        )
                    ],
                )
                self.assertIn("No file after reconnect", wave["dispatch"][0]["prompt"])
            self.assertEqual(wave["phase"], "verify")
            self.assertEqual(len(wave["dispatch"]), 2)

    def test_missing_independent_result_keeps_review_partial(self):
        self.start(
            "high",
            "blind",
            base_sha="a" * 40,
            head_sha="b" * 40,
            settings="assignment_recovery: false",
        )
        case = {
            "scenario": "download",
            "initial_state": {"files": 1},
            "action": "open file",
        }
        self.call(
            "plan",
            {
                "assignments": ["read", "cost", "cleanup", "compare"],
                "scenarios": [{**case, "goal": "read the file"}],
            },
        )
        observed = {
            **case,
            "basis": "download contract",
            "status": "passed",
            "expected": {"ok": True},
            "actual": {"ok": True},
            "base_actual": {"ok": True},
            "base_evidence": "base handler",
            "evidence": "head handler",
        }
        self.call(
            "submit",
            [
                self.result(
                    "initial-1", scenarios=[observed], alternate_na="single fixture"
                ),
                *[self.result(f"initial-{i}") for i in range(2, 5)],
            ],
        )
        wave = self.call("next", {"gaps": ["resource limit"]})
        self.assertEqual(
            [job["assignment"] for job in wave["dispatch"]],
            ["resource limit", "download"],
        )
        self.call("submit", [self.result("gap-1"), self.result("gap-2")])
        self.call("submit", [self.result("verify-1"), self.result("verify-2")])
        with self.assertRaisesRegex(ValueError, "Missing independent scenario check"):
            self.call(
                "finish",
                {
                    "status": "complete",
                    "coverage": "files",
                    "stale": False,
                    "uncovered_areas": [],
                },
            )

    def test_new_checks_can_be_disabled(self):
        keys = ["outcome_contract", "interaction_parity", "base_rules", "design_review"]
        self.start(
            "high",
            "blind",
            settings="\n".join(f"{k}: false" for k in keys),
            base_sha="a" * 40,
            head_sha="b" * 40,
        )
        plan = {
            "assignments": ["read", "cost", "cleanup", "compare"],
            "checks": {"initial-2": ["simplification"]},
        }
        with self.assertRaisesRegex(ValueError, "Supply scenario"):
            self.call(
                "plan",
                dict(
                    plan,
                    scenarios=[
                        {
                            "scenario": "export",
                            "initial_state": {"n": 1},
                            "action": "export",
                            "goal": "save",
                        }
                    ],
                ),
            )
        for job in self.call("plan", plan)["dispatch"]:
            for key in keys:
                self.assertNotIn(briefs.SIGNALS[key], job["prompt"])

    def test_high_profiles_are_request_relative_and_isolated(self):
        roles = ["outcomes", "resources", "lifecycle", "parity"]
        for number, focus in enumerate(
            ["correctness", "cost", "recovery", "correctness"], 1
        ):
            info = self.start("high", "blind", series_round=number)
            self.assertEqual(info["budget"]["profile"], focus)
            self.assertEqual(info["budget"]["turns"], 8)
            self.assertNotIn("calls", info["budget"])
            self.assertNotIn("words", info["budget"])
            self.assertEqual(len(info["specialties"]), 4)
            jobs = self.call("plan", {"assignments": roles})["dispatch"]
            self.assertEqual(len(jobs), 4)
            for role, job in zip(roles, jobs):
                self.assertEqual(job["fork_turns"], "none")
                self.assertIn(briefs.SIGNALS[focus], job["prompt"])
                for key in roles:
                    self.assertEqual(briefs.SIGNALS[key] in job["prompt"], key == role)
        self.assertEqual(self.start("high")["budget"]["profile"], "correctness")
        with self.assertRaisesRegex(ValueError, "positive series_round"):
            self.start("high", series_round=0)

    def test_high_requires_one_changed_state_or_documented_limit(self):
        self.start("high", "blind", base_sha="a" * 40, head_sha="b" * 40)
        case = {
            "action": "read file",
            "initial_state": {"status": "ready", "exists": True},
            "scenario": "file present",
        }
        jobs = self.call(
            "plan",
            {
                "assignments": ["read", "cost", "cleanup", "compare"],
                "scenarios": [case],
            },
        )["dispatch"]
        self.assertIn(briefs.SIGNALS["alternate_states"], jobs[0]["prompt"])
        self.assertNotIn("if budget permits", jobs[0]["prompt"])
        primary = {
            **case,
            "expected": {"ok": True},
            "actual": {"ok": True},
            "base_actual": {"ok": True},
            "status": "passed",
            "base_evidence": "base.py:4",
            "evidence": "head.py:4",
        }
        other = {
            **primary,
            "scenario": "file absent",
            "initial_state": {"status": "ready", "exists": False},
        }
        for cases in (
            [primary],
            [primary, {**primary, "scenario": "duplicate"}],
            [primary, {**other, "action": "delete file"}],
            [
                primary,
                {**other, "initial_state": {"status": "deleted", "exists": False}},
            ],
        ):
            with self.assertRaisesRegex(ValueError, "one changed initial field"):
                self.call("submit", [self.result("initial-1", scenarios=cases)])
        self.assertEqual(self.call("export")["results"], [])
        blocked = {
            **other,
            "status": "blocked",
            "actual": None,
            "base_actual": None,
            "evidence": "Missing storage configuration",
        }
        coverage = self.call(
            "submit",
            [
                self.result("initial-1", scenarios=[primary, blocked]),
                *[self.result(f"initial-{i}") for i in range(2, 5)],
            ],
        )
        self.assertEqual(coverage["scenario_gaps"], ["file absent"])
        gap = self.call("next")["dispatch"][0]
        self.assertEqual(gap["assignment"], "file absent")
        self.assertEqual(
            gap["scenario_cases"][0]["initial_state"], other["initial_state"]
        )
        self.assertNotIn(blocked["evidence"], gap["prompt"])
        wrong = {**primary, "scenario": other["scenario"]}
        with self.assertRaisesRegex(ValueError, "blocked initial state"):
            self.call("submit", [self.result("gap-1", scenarios=[wrong])])
        checked = {
            **other,
            "expected": {"ok": False},
            "actual": {"ok": False},
            "base_actual": {"ok": False},
        }
        result = self.call("submit", [self.result("gap-1", scenarios=[checked])])
        self.assertEqual(result["scenario_gaps"], [])

    def test_high_controls_can_be_disabled(self):
        info = self.start(
            "high",
            settings="technical_specialties: false\nround_profiles: false\nalternate_states: false",
        )
        self.assertNotIn("profile", info["budget"])
        self.assertEqual(info["specialties"][1], "Code quality and callers")
        jobs = self.call("plan", {"assignments": info["specialties"]})["dispatch"]
        self.assertNotIn(briefs.SIGNALS["alternate_states"], jobs[0]["prompt"])
        self.assertNotIn(briefs.SIGNALS["resources"], jobs[1]["prompt"])
        self.call("submit", [self.result("initial-1")])

    def test_private_plan_drives_gap_without_spending_verifier_turn(self):
        self.start(mode="blind")
        planned = ["change shipping day", "cancel an edit"]
        plan = self.call(
            "plan", {"assignments": ["user outcomes", "state"], "scenarios": planned}
        )
        first, second = [job["prompt"] for job in plan["dispatch"]]
        self.assertNotIn(planned[0], first + second)
        self.assertIn("Independently", first)
        self.assertNotIn("Independently", second)
        self.assertIn("must stay unchanged", first)
        observation = {
            "scenario": planned[0],
            "initial_state": {"day": 1, "quantity": 2},
            "action": "change day to 2",
            "expected": {"day": 2, "quantity": 2},
            "actual": {"day": 2, "quantity": 2},
            "status": "passed",
            "evidence": "update.py:5 preserves quantity",
        }
        coverage = self.call(
            "submit",
            [
                self.result("initial-1", scenarios=[observation]),
                self.result("initial-2"),
            ],
        )
        self.assertEqual(coverage["scenario_gaps"], [planned[1]])
        gap = self.call("next")
        self.assertEqual(gap["dispatch"][0]["assignment"], planned[1])
        self.assertNotIn("update.py", gap["dispatch"][0]["prompt"])
        cancel = {
            **observation,
            "scenario": planned[1],
            "action": "cancel edit",
            "expected": {"day": 1},
            "actual": {"day": 1},
            "evidence": "form.py:3 discards draft",
        }
        verify = self.call("submit", [self.result("gap-1", scenarios=[cancel])])
        self.assertEqual(verify["phase"], "verify")
        self.assertNotIn("cancel edit", verify["dispatch"][0]["prompt"])
        self.assertEqual(
            self.call("submit", [self.result("verify-1")])["scenario_gaps"], []
        )
        finished = self.call(
            "finish",
            {
                "status": "complete",
                "coverage": "both actions",
                "stale": False,
                "uncovered_areas": [],
            },
        )
        self.assertEqual(finished["turns"], 4)
        export = self.call("export")
        self.assertEqual(
            export["scenario_checks"][0]["initial_state"], observation["initial_state"]
        )
        self.assertEqual(export["scenarios"], planned)
        aggregate = workflow.run("stats", "example/change", {})["scenario_coverage"][0]
        self.assertEqual((aggregate["planned"], aggregate["checked"]), (2, 2))

    def test_uncovered_scenario_blocks_completion_without_spare_turn(self):
        self.start(level="low")
        self.call("plan", {"assignments": ["review"], "scenarios": ["edit quantity"]})
        self.call("submit", [self.result("initial-1")])
        verify = self.call("next")
        self.assertEqual(verify["phase"], "verify")
        self.assertEqual(verify["scenario_gaps"], ["edit quantity"])
        self.call("submit", [self.result("verify-1")])
        with self.assertRaisesRegex(ValueError, "scenario"):
            self.call(
                "finish",
                {
                    "status": "complete",
                    "coverage": "reviewed",
                    "stale": False,
                    "uncovered_areas": [],
                },
            )
        self.call(
            "finish",
            {
                "status": "partial",
                "gaps": "edit quantity",
                "uncovered_areas": ["edit quantity"],
            },
        )

    def test_coverage_requires_explicit_plan_and_evidence_from_finders(self):
        self.start()
        request = {"assignments": ["customer action", "technical risks"]}
        with self.assertRaisesRegex(ValueError, "ranked scenarios"):
            workflow.run("plan", self.run_id, request)
        plan = self.call("plan", {**request, "scenarios": ["edit item"]})
        self.assertEqual(len(plan["dispatch"]), 2)
        observation = {
            "scenario": "edit item",
            "initial_state": {"color": "blue"},
            "action": "edit name",
            "expected": {"color": "blue"},
            "actual": {"color": "red"},
            "status": "failed",
            "defect_id": "color",
            "evidence": "items:3 resets color",
        }
        claim = {
            "defect_id": "color",
            "location": "items:3",
            "claim": "rename resets color",
        }
        for bad, claims in [
            ({}, []),
            ({"actual": {}}, [claim]),
            ({"evidence": " "}, [claim]),
            ({"initial_state": []}, [claim]),
            ({"status": "inconclusive"}, [claim]),
        ]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.call(
                    "submit",
                    [
                        self.result(
                            "initial-1",
                            scenarios=[{**observation, **bad}],
                            candidates=claims,
                        )
                    ],
                )
        self.assertEqual(self.call("export")["results"], [])
        self.call(
            "submit",
            [
                self.result("initial-1", candidates=[claim], scenarios=[observation]),
                self.result("initial-2"),
            ],
        )
        verify = self.call("next")
        self.assertEqual(verify["phase"], "verify")
        self.assertIn("rename resets color", verify["dispatch"][0]["prompt"])
        self.assertNotIn("items:3 resets color", verify["dispatch"][0]["prompt"])
        with self.assertRaisesRegex(ValueError, "Scenario coverage unavailable"):
            self.call("submit", [self.result("verify-1", scenarios=[observation])])

    def test_blocked_recheck_counts_once_and_additional_actions_stay_separate(self):
        self.start()
        self.call(
            "plan", {"assignments": ["display", "quality"], "scenarios": ["show item"]}
        )
        blocked = {
            "scenario": "show item",
            "initial_state": {"items": 1},
            "action": "open list",
            "expected": {"visible": 1},
            "status": "blocked",
            "evidence": "missing list fixture",
        }
        passed = {
            **blocked,
            "actual": {"visible": 1},
            "status": "passed",
            "evidence": "list:7 displays item",
        }
        coverage = self.call(
            "submit",
            [
                self.result("initial-1", scenarios=[blocked]),
                self.result(
                    "initial-2", scenarios=[{**passed, "scenario": "open search"}]
                ),
            ],
        )
        self.assertEqual(coverage["scenario_gaps"], ["show item"])
        gap = self.call("next", {"gaps": ["show item"]})
        self.assertIn("vary only one input", gap["dispatch"][0]["prompt"])
        self.call("submit", [self.result("gap-1", scenarios=[passed])])
        stats = workflow.run("stats", "example/change", {})["scenario_coverage"][0]
        self.assertEqual(
            stats,
            {
                "run_id": self.run_id,
                "planned": 1,
                "checked": 1,
                "paired_checked": 0,
                "additional": 1,
                "gaps": 0,
            },
        )
        self.assertEqual(len(self.call("export")["scenario_checks"]), 3)

    def test_explicit_technical_gap_retains_priority_and_prompt(self):
        self.start()
        self.call(
            "plan", {"assignments": ["display", "quality"], "scenarios": ["open list"]}
        )
        self.call("submit", [self.result("initial-1"), self.result("initial-2")])
        gap = self.call("next", {"gaps": ["migration"]})
        self.assertEqual(gap["dispatch"][0]["assignment"], "migration")
        self.assertNotIn("initial_state", gap["dispatch"][0]["prompt"])
        self.assertNotIn("ordinary action", gap["dispatch"][0]["prompt"])
        self.assertEqual(gap["scenario_gaps"], ["open list"])

    def test_paired_cases_use_initial_workers_and_recheck_a_blocked_case(self):
        info = self.start(base_sha="a" * 40, head_sha="b" * 40)
        self.assertTrue(info["revision_comparison"])
        rename = {
            "scenario": "rename a blue item",
            "initial_state": {"name": "draft", "color": "blue"},
            "action": "rename to final",
        }
        cancel = {
            **rename,
            "scenario": "cancel a rename",
            "action": "cancel edit",
        }
        plan = self.call(
            "plan",
            {
                "assignments": ["caller behavior", "technical risks"],
                "scenarios": [rename, cancel],
            },
        )
        first, second = plan["dispatch"]
        self.assertEqual(first["scenario_cases"], [rename])
        self.assertEqual(second["scenario_cases"], [cancel])
        self.assertNotIn(cancel["action"], first["prompt"])
        self.assertNotIn(rename["action"], second["prompt"])
        self.assertIn("technical risks", second["prompt"])
        self.assertIn(briefs.SIGNALS["behavior_inventory"], first["prompt"])
        self.assertIn(briefs.SIGNALS["single_change_scenario"], first["prompt"])
        self.assertIn(briefs.SIGNALS["independent_scenarios"], first["prompt"])
        self.assertIn(
            "same initial state and action on base and head", second["prompt"]
        )
        claim = {
            "defect_id": "d1",
            "location": "items.py:17",
            "claim": "rename resets color",
        }
        initial = {
            **rename,
            "expected": {"name": "final", "color": "blue"},
            "actual": {"name": "final", "color": "gray"},
            "status": "failed",
            "defect_id": "d1",
            "evidence": "items.py:17 replaces color with the default",
        }
        paired = {
            **initial,
            "base_actual": {"name": "final", "color": "blue"},
            "base_evidence": "items.py:15 preserves color",
        }
        for evidence, error in (
            ({**initial, "base_evidence": paired["base_evidence"]}, "base_actual"),
            ({**paired, "action": "rename to other"}, "match the planned"),
            ({**paired, "base_evidence": None}, "base_evidence"),
            ({**paired, "base_actual": {"name": "final"}}, "same observation fields"),
        ):
            with (
                self.subTest(evidence=evidence),
                self.assertRaisesRegex(ValueError, error),
            ):
                self.call(
                    "submit",
                    [
                        self.result(
                            "initial-1", candidates=[claim], scenarios=[evidence]
                        )
                    ],
                )
            self.assertFalse(self.call("export")["results"])
        blocked = {
            **cancel,
            "expected": {"name": "draft", "color": "blue"},
            "status": "blocked",
            "evidence": "Base cancel result is unknown",
        }
        coverage = self.call(
            "submit",
            [
                self.result("initial-1", candidates=[claim], scenarios=[paired]),
                self.result("initial-2", scenarios=[blocked]),
            ],
        )
        gap = coverage["dispatch"][0]
        self.assertEqual(gap["retry_of"], "initial-2")
        self.assertEqual(gap["scenario_cases"], [cancel])
        recheck = {
            **blocked,
            "base_actual": blocked["expected"],
            "base_evidence": "items.py:14 leaves the item unchanged",
            "actual": blocked["expected"],
            "evidence": "items.py:14 leaves the item unchanged",
            "status": "passed",
        }
        other_color = {
            **paired,
            "scenario": "rename a green item",
            "initial_state": {"name": "draft", "color": "green"},
            "expected": {"name": "final", "color": "green"},
            "base_actual": {"name": "final", "color": "green"},
        }
        verify = self.call(
            "submit",
            [
                self.result(
                    gap["pass_id"], candidates=[claim], scenarios=[recheck, other_color]
                )
            ],
        )
        self.assertFalse(verify["scenario_gaps"])
        self.assertEqual(verify["flexible_turns"], 1)
        verifier = self.call("next")["dispatch"][0]["prompt"]
        self.assertIn(rename["action"], verifier)
        self.assertIn('"color":"green"', verifier)
        self.assertNotIn(paired["base_evidence"], verifier)
        self.assertNotIn("gray", verifier)
        export = self.call("export")
        self.assertEqual(export["scenario_cases"], [rename, cancel])
        checks = {
            row["scenario"]: row
            for row in export["scenario_checks"]
            if row["status"] != "blocked"
        }
        self.assertEqual(
            checks[rename["scenario"]]["base_actual"], paired["base_actual"]
        )
        stats = workflow.run("stats", "example/change", {})["scenario_coverage"][0]
        self.assertEqual(
            (stats["planned"], stats["checked"], stats["paired_checked"]), (2, 2, 2)
        )

    def test_paired_cases_fall_back_for_dirty_snapshots_or_explicit_opt_out(self):
        for settings, refs in (
            ("revision_comparison: false", {}),
            ("", {"local_diff_hash": "working-tree"}),
        ):
            with self.subTest(settings=settings, refs=refs):
                info = self.start(
                    level="low",
                    settings=settings,
                    base_sha="a" * 40,
                    head_sha="b" * 40,
                    **refs,
                )
                self.assertFalse(info.get("revision_comparison"))
                plan = self.call(
                    "plan",
                    {"assignments": ["review"], "scenarios": ["cancel a rename"]},
                )
                self.assertNotIn("scenario_cases", plan["dispatch"][0])
                self.assertNotIn("base_actual", plan["dispatch"][0]["prompt"])

    def test_batch_assigns_uncovered_actions_without_granting_coverage(self):
        actions = ["change color", "clear color", "restore color", "reopen"]
        for enabled in (True, False):
            with self.subTest(enabled=enabled):
                self.start(
                    settings=f"scenario_batching: {str(enabled).lower()}\nassignment_recovery: false"
                )
                plan = self.call(
                    "plan", {"assignments": ["edit", "quality"], "scenarios": actions}
                )
                self.assertNotIn(actions[1], json.dumps(plan["dispatch"]))
                self.call(
                    "submit", [self.result("initial-1"), self.result("initial-2")]
                )
                gap = self.call("next")
                (job,) = gap["dispatch"]
                self.assertEqual(job["assignment"], actions[0])
                self.assertEqual(
                    job.get("additional_scenarios", []), actions[1:3] if enabled else []
                )
                self.assertEqual(actions[1] in job["prompt"], enabled)
                self.assertNotIn(actions[3], job["prompt"])
                self.assertEqual(gap["remaining"], 1)
                verify = self.call("submit", [self.result("gap-1")])
                self.assertEqual(verify["phase"], "verify")
                self.assertEqual(verify["scenario_gaps"], actions)
                self.assertNotIn(actions[1], verify["dispatch"][0]["prompt"])
                self.call("submit", [self.result("verify-1")])
                with self.assertRaisesRegex(ValueError, "clear color"):
                    self.call(
                        "finish",
                        {
                            "status": "complete",
                            "coverage": "edit",
                            "stale": False,
                            "uncovered_areas": [],
                        },
                    )
                finished = self.call(
                    "finish",
                    {
                        "status": "partial",
                        "coverage": "edit",
                        "stale": False,
                        "gaps": "Missing action traces",
                        "uncovered_areas": actions,
                    },
                )
                self.assertEqual(finished["status"], "partial")

    def test_batch_respects_priority_budget_and_distinct_assignments(self):
        actions = ["save", "cancel", "retry", "resume", "edit", "delete", "undo"]
        self.assertEqual(
            workflow.batch_scenarios(actions[:2], actions[2:], actions),
            {"save": ["retry", "edit"], "cancel": ["resume", "delete"]},
        )
        self.assertEqual(workflow.batch_scenarios(["migration"], actions, actions), {})
        self.assertEqual(
            workflow.batch_scenarios(
                ["save"], ["cancel", "rollback", "retry"], actions
            ),
            {"save": ["cancel"]},
        )
        long_action = "a" * 161
        self.assertEqual(
            workflow.batch_scenarios(
                ["save"], [long_action, "cancel"], actions + [long_action]
            ),
            {},
        )

    def test_inventory_is_optional_and_keeps_technical_assignment_isolated(self):
        for disabled in (
            None,
            "user_scenario",
            "scenario_review",
            "behavior_inventory",
        ):
            with self.subTest(disabled=disabled):
                info = self.start(settings=f"{disabled}: false" if disabled else "")
                self.assertEqual(
                    "changed and removed" in info["scenario_coverage"], disabled is None
                )
                first, technical = self.call(
                    "plan", {"assignments": ["save", "recovery"]}
                )["dispatch"]
                self.assertEqual(
                    "changed and removed" in first["prompt"], disabled is None
                )
                self.assertNotIn("changed and removed", technical["prompt"])

    def test_single_change_only_reaches_scenario_reviewers(self):
        cue = "vary only one input"
        for disabled in (
            None,
            "single_change_scenario",
            "user_scenario",
            "scenario_review",
        ):
            with self.subTest(disabled=disabled):
                self.start(settings=f"{disabled}: false" if disabled else "")
                plan = self.call("plan", {"assignments": ["edit", "quality"]})
                first, technical = plan["dispatch"]
                self.assertEqual(first["prompt"].count(cue), int(disabled is None))
                self.assertNotIn(cue, technical["prompt"])
                self.assertEqual(plan["remaining"], 2)

    def test_scenario_switches_are_independent_and_pinned(self):
        for trace in (False, True):
            for independent in (False, True):
                for coverage in (False, True):
                    flags = {
                        "scenario_review": trace,
                        "independent_scenarios": independent,
                        "scenario_coverage": coverage,
                    }
                    with self.subTest(**flags):
                        start = self.start(
                            settings="\n".join(
                                f"{key}: {str(value).lower()}"
                                for key, value in flags.items()
                            )
                        )
                        self.assertEqual("scenario_coverage" in start, coverage)
                        (self.var / "features.yaml").write_text("")
                        plan = workflow.run(
                            "plan",
                            self.run_id,
                            {
                                "assignments": ["rename", "quality"],
                                **({"scenarios": ["edit item"]} if coverage else {}),
                            },
                        )
                        first, technical = plan["dispatch"]
                        self.assertEqual(
                            briefs.SIGNALS["user_scenario"] in first["prompt"],
                            not trace,
                        )
                        self.assertEqual(
                            briefs.SIGNALS["single_change_scenario"] in first["prompt"],
                            trace,
                        )
                        for flag, enabled in flags.items():
                            self.assertEqual(
                                briefs.SIGNALS[flag] in first["prompt"], enabled
                            )
                            self.assertNotIn(briefs.SIGNALS[flag], technical["prompt"])
                        self.assertEqual(plan["remaining"], 2)
                        self.assertNotIn("calls", plan)
                        self.assertNotIn("words", plan)

    def test_unplanned_blocked_action_is_named_even_when_all_plans_pass(self):
        self.start(level="low")
        self.call("plan", {"assignments": ["edit"], "scenarios": ["save"]})
        passed = {
            "scenario": "save",
            "initial_state": {"name": "draft"},
            "action": "save",
            "expected": {"name": "final", "color": "blue"},
            "actual": {"color": "blue", "name": "final"},
            "status": "passed",
            "evidence": "form:2 preserves color",
        }
        blocked = {
            **passed,
            "scenario": "undo edit",
            "action": "undo",
            "status": "blocked",
            "actual": None,
            "evidence": "undo handler unavailable",
        }
        self.call("submit", [self.result("initial-1", scenarios=[passed, blocked])])
        self.call("next")
        self.call("submit", [self.result("verify-1")])
        with self.assertRaisesRegex(ValueError, "undo edit"):
            self.call(
                "finish",
                {
                    "status": "complete",
                    "coverage": "save",
                    "stale": False,
                    "uncovered_areas": [],
                },
            )
        self.assertEqual(self.call("export")["scenario_gaps"], ["undo edit"])

    def test_contradictory_status_is_rejected_atomically(self):
        self.start(level="low")
        self.call("plan", {"assignments": ["rename"], "scenarios": ["rename"]})
        trace = {
            "scenario": "rename",
            "action": "rename",
            "initial_state": {"style": "bold"},
            "expected": {"style": "bold"},
            "actual": {"style": "plain"},
            "evidence": "list:2",
        }
        with self.assertRaisesRegex(ValueError, "status"):
            self.call(
                "submit",
                [self.result("initial-1", scenarios=[{**trace, "status": "passed"}])],
            )
        with self.assertRaisesRegex(ValueError, "status"):
            self.call(
                "submit",
                [
                    self.result(
                        "initial-1",
                        scenarios=[
                            {**trace, "status": "failed", "actual": trace["expected"]}
                        ],
                    )
                ],
            )
        with self.assertRaisesRegex(ValueError, "status"):
            self.call(
                "submit",
                [
                    self.result(
                        "initial-1",
                        scenarios=[
                            {
                                **trace,
                                "expected": {"total": 0},
                                "actual": {"total": -0.0},
                                "status": "failed",
                            }
                        ],
                    )
                ],
            )
        self.assertEqual(self.call("export")["results"], [])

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
        pending = self.call(
            "submit",
            [
                self.result(
                    "initial-1",
                    candidates=[one],
                    check_evidence={"rollback": "a:1 restores"},
                )
            ],
        )
        self.assertEqual(pending["pending"], ["initial-2"])
        coverage = self.call(
            "submit",
            [
                self.result(
                    "initial-2",
                    candidates=[one, two],
                    check_evidence={"test_quality": "a:2 assertion"},
                )
            ],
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

    def test_recovery_preserves_assignments_evidence_and_spare_turn(self):
        for status, gap in [
            ("failed", "instructions only"),
            ("partial", "backend subset"),
            ("complete", "pagination skipped"),
            ("timeout", "call limit"),
        ]:
            with self.subTest(status=status):
                info = self.start()
                self.assertEqual(info["budget"]["retries_per_assignment"], 2)
                plan = self.call(
                    "plan",
                    {
                        "assignments": ["state", "all pages"],
                        "required_checks": {"initial-2": ["read page two"]},
                        "checks": {"initial-2": ["test_quality"]},
                    },
                )
                self.assertNotIn("tool calls", plan["dispatch"][1]["prompt"])
                wave = self.call(
                    "submit",
                    [
                        self.result("initial-1"),
                        self.result("initial-2", status=status, gaps=gap),
                    ],
                )
                (retry,) = wave["dispatch"]
                self.assertEqual(retry["retry_of"], "initial-2")
                self.assertEqual(
                    retry["required_checks"], ["read page two", "test_quality"]
                )
                self.assertNotIn(gap, retry["prompt"])
                self.assertEqual(
                    self.call("next", {"gaps": []})["pending"], [retry["pass_id"]]
                )
                second = self.call(
                    "submit",
                    [
                        self.result(
                            retry["pass_id"],
                            check_evidence={
                                "test_quality": "test:2 expects both pages"
                            },
                            tool_calls=14,
                        )
                    ],
                )
                (final,) = second["dispatch"]
                self.assertEqual(final["pass_id"], "initial-2-retry-2")
                coverage = self.call(
                    "submit",
                    [
                        self.result(
                            final["pass_id"],
                            tool_calls=18,
                            check_evidence={
                                "read page two": "reader:3 follows next page",
                                "test_quality": "test:2 expects both pages",
                            },
                        )
                    ],
                )
                self.assertEqual(coverage["flexible_turns"], 1)
                self.assertNotIn("partial_finders", coverage)
                self.call("next", {"gaps": []})
                self.call("submit", [self.result("verify-1")])
                self.call("next")
                done = self.call(
                    "finish",
                    {
                        "status": "complete",
                        "coverage": "both pages",
                        "uncovered_areas": [],
                        "stale": False,
                    },
                )
                self.assertEqual(done["turns"], 3)
                data = self.call("export")
                self.assertEqual(len(data["workflow"]["recoveries"]), 2)
                self.assertEqual(len(data["results"]), 5)
                metrics = workflow.run("stats", "example/change", {})["recovery"]
                row = next(item for item in metrics if item["run_id"] == self.run_id)
                self.assertEqual(
                    (row["retries"], row["recovered"], row["tool_calls"]), (2, 1, 32)
                )

    def test_all_levels_prefer_astra_and_record_the_scheduled_effort(self):
        for level, effort in (("low", "medium"), ("medium", "medium"), ("high", "high")):
            with self.subTest(level=level):
                run = self.start(level)
                plan = {
                    "models": {
                        "luna": "gpt-6-luna",
                        "sol": "gpt-6.2-sol",
                        "astra": "gpt-6.3-astra",
                    },
                    "assignments": run["specialties"],
                }
                jobs = self.call("plan", plan)["dispatch"]
                self.assertEqual(len(jobs), len(run["specialties"]))
                for job in jobs:
                    self.assertEqual(
                        (job["model"], job["effort"]), ("gpt-6.3-astra", effort)
                    )
                for row in self.call("export")["passes"]:
                    self.assertEqual(row["requested_model"], "gpt-6.3-astra")
                    self.assertEqual(row["requested_effort"], effort)

    def test_sol_fallback_uses_high_effort_through_retry_and_verification(self):
        self.start("low")
        plan = {
            "models": {"astra": "gpt-6.2-astra", "sol": "gpt-6.2-sol"},
            "assignments": ["user action"],
        }
        jobs = self.call("plan", plan)["dispatch"]
        failure = {"pass_id": "initial-1", "status": "failed", "gaps": "worker exited"}
        retry = self.call("submit", [failure])["dispatch"]
        self.call("submit", [self.result(retry[0]["pass_id"])])
        verify = self.call("next", {})["dispatch"]
        for batch in (jobs, retry, verify):
            (job,) = batch
            self.assertEqual((job["model"], job["effort"]), ("gpt-6.2-sol", "high"))
        for row in self.call("export")["passes"]:
            self.assertEqual(row["requested_model"], "gpt-6.2-sol")
            self.assertEqual(row["requested_effort"], "high")

    def test_no_implicit_downgrade_when_neither_model_is_available(self):
        self.start()
        plan = {"assignments": ["outcome", "quality"]}
        for models in ({}, {"luna": "gpt-6-luna"}, {"sol": "gpt-6.1-sol"}):
            with self.assertRaisesRegex(ValueError, "No supported reviewer"):
                self.call("plan", {**plan, "models": models})
            self.assertEqual(self.call("export")["passes"], [])
        for job in self.call("plan", plan)["dispatch"]:
            self.assertEqual((job["model"], job["effort"]), ("gpt-6.3-astra", "medium"))

    def test_exit_without_result_and_fresh_high_replacement(self):
        self.start("high")
        plan = self.call("plan", {"assignments": ["read", "cost", "state", "compare"]})
        pending = self.call(
            "submit", [self.result(f"initial-{i}") for i in range(2, 5)]
        )
        self.assertEqual(pending["pending"], ["initial-1"])
        self.assertIn("exited", pending["pending_action"])
        wave = self.call(
            "submit",
            [{"pass_id": "initial-1", "status": "failed", "gaps": "worker exited"}],
        )
        (job,) = wave["dispatch"]
        for key in ("model", "effort", "fork_turns", "assignment"):
            self.assertEqual(job[key], plan["dispatch"][0][key])
        self.assertIn(briefs.SIGNALS["alternate_states"], job["prompt"])
        with self.assertRaisesRegex(ValueError, "two cases"):
            self.call("submit", [self.result(job["pass_id"])])
        coverage = self.call(
            "submit",
            [self.result(job["pass_id"], alternate_na="fixed input at reader:2")],
        )
        self.assertEqual(coverage["flexible_turns"], 2)

    def test_gap_retry_preserves_independent_verification(self):
        self.start()
        self.call("plan", {"assignments": ["state", "cost"]})
        self.call("submit", [self.result("initial-1"), self.result("initial-2")])
        self.call("next", {"gaps": ["check page two"]})
        (retry,) = self.call(
            "submit", [self.result("gap-1", status="partial", gaps="skipped page two")]
        )["dispatch"]
        self.assertEqual(retry["assignment"], "check page two")
        verify = self.call(
            "submit",
            [self.result(retry["pass_id"], coverage="reader:3 follows next page")],
        )
        self.assertEqual(verify["phase"], "verify")
        self.call("submit", [self.result("verify-1")])
        done = self.call(
            "finish",
            {
                "status": "complete",
                "coverage": "all pages",
                "uncovered_areas": [],
                "stale": False,
            },
        )
        self.assertEqual(done["turns"], 4)
        self.assertEqual(done["gap_finders"], 1)

    def test_recovery_stops_after_two_attempts_and_names_blocker(self):
        self.start("low")
        self.call("plan", {"assignments": ["read all pages"]})
        wave = self.call("submit", [self.result("initial-1", coverage=None)])
        for attempt in (1, 2):
            (job,) = wave["dispatch"]
            self.assertEqual(job["pass_id"], f"initial-1-retry-{attempt}")
            wave = self.call(
                "submit",
                [self.result(job["pass_id"], status="failed", gaps="source missing")],
            )
        self.assertEqual(wave["phase"], "partial")
        self.assertEqual(wave["blockers"][0]["reason"], "source missing")
        self.assertFalse(self.call("advance")["dispatch"])
        with self.assertRaisesRegex(ValueError, "scheduled verification"):
            self.call(
                "finish",
                {
                    "status": "complete",
                    "coverage": "pages",
                    "stale": False,
                    "uncovered_areas": [],
                },
            )
        self.call(
            "finish",
            {
                "status": "partial",
                "gaps": "source missing",
                "uncovered_areas": ["pages"],
            },
        )

    def test_missing_verification_and_dedicated_checks_get_replacements(self):
        self.start()
        self.call("plan", {"assignments": ["state", "cost"]})
        claim = {"defect_id": "lost", "location": "form:1", "claim": "save loses color"}
        self.call(
            "submit",
            [self.result("initial-1", candidates=[claim]), self.result("initial-2")],
        )
        self.call("next")
        check = {
            "defect_id": "lost",
            "method": "trace",
            "verdict": "confirmed",
            "evidence": "form:1 resets color",
        }
        for original in ["verify-1", "correction-1"]:
            wave = self.call("submit", [self.result(original)])
            (retry,) = wave["dispatch"]
            self.assertEqual(retry["retry_of"], original)
            self.assertIn("save loses color", retry["prompt"])
            self.call("submit", [self.result(retry["pass_id"], checks=[check])])
            if original == "verify-1":
                self.call("next", {"priority": ["lost"]})
        self.call(
            "record",
            [
                {
                    "table": "findings",
                    "defect_id": "lost",
                    "scope_status": "in_scope",
                    "category": "state",
                    "severity": "major",
                    "trigger": "save",
                    "impact": "lost color",
                    "evidence": "form:1",
                    "verdict": "confirmed",
                    "reported": True,
                }
            ],
        )
        self.call(
            "finish",
            {
                "status": "complete",
                "coverage": "save",
                "uncovered_areas": [],
                "stale": False,
            },
        )

    def test_limits_can_be_restored_independently(self):
        self.start(settings="flexible_limits: false")
        plan = self.call("plan", {"assignments": ["state", "cost"]})
        self.assertEqual((plan["calls"], plan["words"]), (12, 350))
        self.assertIn("Limit 12 tool calls", plan["dispatch"][0]["prompt"])
        wave = self.call(
            "submit",
            [self.result("initial-1", status="failed"), self.result("initial-2")],
        )
        self.assertEqual(wave["calls"], 12)

    def test_partial_finder_keeps_evidence_but_cannot_complete(self):
        self.start(settings="assignment_recovery: false")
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
                self.start(
                    level="low", settings=settings + "\nassignment_recovery: false"
                )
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
        patterns = {"test_reload", "private_import", "conditional_kwargs"}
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
        self.assertEqual(
            json.loads(metrics[0]["applied_signals"]),
            [
                "independent_scenarios",
                "scenario_review",
                "single_change_scenario",
                "behavior_inventory",
                "scenario_coverage",
                "revision_comparison",
            ],
        )
        self.assertEqual(
            json.loads(metrics[1]["applied_signals"]),
            sorted(patterns) + ["base_rules", "interaction_parity"],
        )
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
