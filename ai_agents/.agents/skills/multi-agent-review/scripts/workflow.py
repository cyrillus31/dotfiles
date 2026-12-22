"""Reserve each review wave atomically. The Codex coordinator launches native workers."""

import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
from contextlib import closing
from pathlib import Path, PurePosixPath

import briefs
from features import CHECKS, HIGH_SPECIALTIES, PROFILES
from history import lessons


def require(condition, message):
    if not condition:
        raise ValueError(message)


ASTRA = "gpt-6.3-astra"
SOL = "gpt-6.2-sol"


def worker_settings(models, level):
    if models.get("astra") == ASTRA:
        return ASTRA, "high" if level == "high" else "medium"
    if models.get("sol") == SOL:
        return SOL, "high"
    raise ValueError(f"No supported reviewer available. Supply {ASTRA} or {SOL}.")


def scenarios(values):
    require(isinstance(values, list), "Provide an ordered list of scenarios")
    require(
        all(isinstance(value, str) and value.strip() for value in values),
        "Empty scenario",
    )
    require(len(set(values)) == len(values), "Duplicate scenarios")
    return values


def revision_comparison(review, flags):
    return (
        flags.get("scenario_coverage")
        and flags.get("revision_comparison")
        and not review.get("local_diff_hash")
        and all(
            re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", review.get(key) or "")
            for key in ("base_sha", "head_sha")
        )
    )


def planned_scenarios(values, compare_revisions, allow_goal=False):
    if not compare_revisions:
        return dict.fromkeys(scenarios(values))
    require(isinstance(values, list), "Provide an ordered list of concrete scenarios")
    for case in values:
        require(
            isinstance(case, dict)
            and case.keys() - ({"goal"} if allow_goal else set())
            == {"scenario", "initial_state", "action"}
            and isinstance(case["initial_state"], dict)
            and case["initial_state"]
            and isinstance(case["action"], str)
            and case["action"].strip(),
            "Supply scenario, initial_state and action per concrete scenario",
        )
        if "goal" in case:
            require(
                isinstance(case["goal"], str) and case["goal"].strip(),
                "Supply a caller goal",
            )
    names = scenarios([case["scenario"] for case in values])
    return {
        name: json.dumps(
            {key: value for key, value in case.items() if key != "scenario"}
        )
        for name, case in zip(names, values)
    }


def diff_signals(source, review, flags):
    """Read added lines only. Never send source text or file names to the prompt."""
    enabled = {
        name
        for name in ("private_import", "conditional_kwargs", "test_reload")
        if flags.get(name) and (name != "test_reload" or flags.get("test_quality"))
    }
    refs = [review["base_sha"], review["head_sha"]]
    if (
        not enabled
        or not source
        or not all(
            re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", ref or "") for ref in refs
        )
    ):
        return []
    if not isinstance(source, str) or not Path(source).is_absolute():
        raise ValueError("Supply an absolute repository path")
    with tempfile.TemporaryFile() as patch:
        try:
            subprocess.run(
                [
                    "git",
                    "-C",
                    source,
                    "diff",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--no-renames",
                    "--dst-prefix=b/",
                    "-U0",
                    *refs,
                    "--",
                ],
                env={**os.environ, "GIT_NO_LAZY_FETCH": "1"},
                stdout=patch,
                stderr=subprocess.DEVNULL,
                timeout=8,
                check=True,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise ValueError(
                "Cannot read pinned diff. Check source or omit it and disclose the skipped scan."
            ) from error
        patch.seek(0)
        data = patch.read(2_000_001)
    if len(data) > 2_000_000:
        return ["scan_limit"]
    found = set()
    for file in data.split(b"\ndiff --git "):
        header, _, body = file.partition(b"\n@@ ")
        path = header.partition(b"\n+++ b/")[2].strip()
        if not path:
            continue
        if path.endswith(b".py") and not re.search(
            rb"(^|/)(tests?/|test_[^/]+$)|_test\.py$", path
        ):
            if re.search(rb"^\+[ \t]*from [\w.]+ import _[a-zA-Z]", body, re.MULTILINE):
                found.add("private_import")
            if re.search(
                rb"^\+[ \t]*\*\*\(\{[^\n]{1,240} if [^\n]{1,240} else \{\}\)",
                body,
                re.MULTILINE,
            ):
                found.add("conditional_kwargs")
        if re.search(rb"\.(test|spec)\.[jt]sx?$", path) and re.search(
            rb"^\+[ \t]*(?:await )?\w+\.reload\(", body, re.MULTILINE
        ):
            found.add("test_reload")
    return sorted(found & enabled)


def batch_scenarios(assignments, pending, missing):
    """Keep primary assignments and stop at the first higher-priority non-scenario gap."""
    owners = [action for action in assignments if action in missing]
    extra = {}
    for index, action in enumerate(pending[: 2 * len(owners)]):
        if action not in missing or len(action) > 160:
            break
        owner = owners[index % len(owners)]
        extra.setdefault(owner, []).append(action)
    return extra


def scenario_gaps(db, run_id):
    return [
        row[0]
        for row in db.execute(
            """SELECT scenario FROM scenario_coverage WHERE run_id=? AND checked=0
           ORDER BY priority IS NULL,priority,scenario""",
            (run_id,),
        )
    ]


def recover(db, review, workers, budget, flags):
    """Replace unfinished assignments without consuming discovery or verification slots."""
    run_id = review["run_id"]
    dispatch, blockers = [], []
    for worker in workers:
        if worker["status"] == "complete":
            continue
        original = worker["original"]
        attempt = worker["attempt"] + 1
        reason = worker["gaps"] or worker["status"]
        if attempt > budget["retries_per_assignment"]:
            blockers.append(
                {
                    "assignment": worker["assignment"],
                    "pass_id": worker["pass_id"],
                    "reason": reason,
                }
            )
            continue
        spec = json.loads(
            db.execute(
                "SELECT spec FROM assignment_specs WHERE run_id=? AND pass_id=?",
                (run_id, original),
            ).fetchone()[0]
        )
        pass_id = f"{original}-retry-{attempt}"
        job = dict(spec["job"], pass_id=pass_id, retry_of=worker["pass_id"])
        db.execute(
            """INSERT INTO passes(run_id,pass_id,role,context_mode,discovery_wave,assignment,
               harness,requested_model,requested_effort,prior_findings_seen)
               SELECT run_id,?,role,context_mode,discovery_wave,assignment,
               harness,requested_model,requested_effort,prior_findings_seen
               FROM passes WHERE run_id=? AND pass_id=?""",
            (pass_id, run_id, original),
        )
        db.execute(
            "INSERT INTO recoveries VALUES(?,?,?,?,?,?)",
            (run_id, pass_id, original, worker["pass_id"], attempt, reason),
        )
        db.execute(
            "UPDATE dedicated_checks SET pass_id=? WHERE run_id=? AND pass_id=?",
            (pass_id, run_id, worker["pass_id"]),
        )
        job["prompt"] = briefs.build(
            db, review, job, budget, flags, spec["checks"], spec["cues"]
        )
        dispatch.append(job)
    if dispatch:
        return {
            "phase": review["phase"],
            "dispatch": dispatch,
            "remaining": budget["turns"] - len(workers),
            **{key: budget[key] for key in ("calls", "words") if key in budget},
        }
    return {
        "phase": "partial",
        "reason": "Recovery exhausted",
        "blockers": blockers,
        "dispatch": [],
    }


def schedule(db, command, run_id, request):
    review = db.execute(
        "SELECT * FROM runs JOIN workflow USING(run_id) WHERE run_id=?", (run_id,)
    ).fetchone()
    require(review, "Start a standard or blind review first")
    phase = review["phase"]
    flags = json.loads(dict(review).get("features") or "{}")
    compare_revisions = revision_comparison(dict(review), flags)
    paths = [
        row[0]
        for row in db.execute("SELECT path FROM review_paths WHERE run_id=?", (run_id,))
    ]
    if not flags.get("component_history", True):
        paths = []
    history = flags.get("project_history", True)
    if command == "lookup":
        require(
            review["mode"] == "standard" and history and review["considered"],
            "History unavailable",
        )
        index = request.get("index")
        sources = json.loads(review["considered"])
        require(
            type(index) is int and 0 <= index < len(sources), "Unknown lesson index"
        )
        for hint in lessons(db, review["project"], run_id, paths):
            if [hint["run_id"], hint["kind"], hint["source"]] == sources[index]:
                return {"coordinator_only": hint}
        raise ValueError("Lesson no longer eligible")
    if review["status"] != "running":
        require(command == "reflect", "Review already frozen")
        return {
            "project_lessons": lessons(db, review["project"], "", paths)
            if history
            else []
        }

    budget = (
        json.loads(dict(review).get("worker_budget") or "null")
        or json.loads(Path(__file__).with_name("budgets.json").read_text())[
            review["level"]
        ]
    )
    workers = db.execute(
        """SELECT pass_id, original, attempt, assignment, role, status, worker_id, coverage, gaps FROM current_passes LEFT JOIN results USING(run_id,pass_id)
           WHERE run_id=? AND role<>'coordinator' ORDER BY original""",
        (run_id,),
    ).fetchall()
    pending = [worker["pass_id"] for worker in workers if worker["status"] is None]
    if pending:
        return {
            "phase": phase,
            "pending": pending,
            "dispatch": [],
            "pending_action": "Wait for active workers. Submit failed or timeout with gaps for a worker that exited without a result.",
        }
    incomplete = [w for w in workers if w["status"] != "complete"]
    if flags.get("assignment_recovery"):
        duplicate = db.execute(
            """SELECT worker_id FROM results JOIN passes USING(run_id,pass_id)
            WHERE run_id=? AND worker_id IS NOT NULL AND role<>'coordinator'
            GROUP BY worker_id HAVING count(*)>1""",
            (run_id,),
        ).fetchone()
        require(not duplicate, "Need independent workers")
        if incomplete and not all(
            w["attempt"] >= budget["retries_per_assignment"] for w in incomplete
        ):
            return recover(db, review, workers, budget, flags)
    if incomplete:
        usable = (
            flags.get("verify_partial_finders")
            and budget["verifiers"]
            and all(
                w["role"] == "finder"
                and w["status"] == "partial"
                and w["worker_id"]
                and (w["coverage"] or "").strip()
                and (w["gaps"] or "").strip()
                for w in incomplete
            )
            and db.execute(
                "SELECT 1 FROM candidates WHERE run_id=? LIMIT 1", (run_id,)
            ).fetchone()
        )
        if not usable:
            if flags.get("assignment_recovery"):
                return recover(db, review, workers, budget, flags)
            return {"phase": "partial", "reason": "Incomplete worker", "dispatch": []}
    identities = {worker["worker_id"] for worker in workers}
    require(
        None not in identities and len(identities) == len(workers),
        "Need independent workers",
    )
    available = budget["turns"] - len(workers)
    spare = available - len(budget["verifiers"])
    automatic = command == "advance"
    if automatic:
        if (
            phase == "verify"
            and available
            and (flags.get("dedicated_checks", True) or flags.get("corrections", True))
        ):
            options = [
                key
                for key, flag in (
                    ("priority", "dedicated_checks"),
                    ("corrections", "corrections"),
                )
                if flags.get(flag, True)
            ]
            return {
                "phase": phase,
                "remaining": available,
                "next_options": options,
                "dispatch": [],
            }
        require(
            phase in {"initial", "gap", "verify", "correction"},
            "No worker wave to advance",
        )
        command = "reflect" if phase == "initial" else "next"

    if command == "reflect":
        require(phase == "initial", "Reflect once after initial discovery")
        hints = (
            []
            if review["mode"] == "blind" or not history
            else lessons(db, review["project"], run_id, paths)
        )
        sources = [[hint["run_id"], hint["kind"], hint["source"]] for hint in hints]
        db.execute(
            "UPDATE workflow SET phase='coverage', considered=? WHERE run_id=?",
            (json.dumps(sources), run_id),
        )
        if automatic and flags.get("deferred_history", True):
            hints = [
                {
                    "kind": hint["kind"],
                    "match": hint["match"],
                    **({"category": hint["category"]} if hint["kind"] != "gap" else {}),
                }
                for hint in hints
            ]
        return {
            "phase": "coverage",
            "flexible_turns": spare,
            "coordinator_only": hints,
            "focus": review["focus"],
            "focus_count": review["focus_count"],
        }

    role, wave = "finder", None
    priority = []
    signals = []
    missing_actions = []
    recheck = None
    extra_actions = {}
    if command == "plan":
        require(phase == "plan", "Plan already reserved")
        paths = scenarios(request.get("paths", []))
        require(
            all(
                not PurePosixPath(path).is_absolute()
                and ".." not in PurePosixPath(path).parts
                for path in paths
            ),
            "Use repository-relative paths",
        )
        db.executemany(
            "INSERT INTO review_paths VALUES(?,?)", [(run_id, path) for path in paths]
        )
        assignments = scenarios(request.get("assignments"))
        require(
            len(assignments) == len(budget["finders"]), "Wrong initial finder count"
        )
        if flags.get("scenario_coverage"):
            require(
                "scenarios" in request, "Supply ranked scenarios, or [] if none apply"
            )
            planned = planned_scenarios(
                request["scenarios"], compare_revisions, flags.get("outcome_contract")
            )
            require(
                all(name == name.strip() for name in planned), "Trim scenario names"
            )
            db.executemany(
                "INSERT INTO scenario_plans(run_id,scenario,priority,case_input) VALUES(?,?,?,?)",
                [
                    (run_id, name, rank, case_input)
                    for rank, (name, case_input) in enumerate(planned.items())
                ],
            )
        else:
            require(not request.get("scenarios"), "Scenario coverage disabled")
        signals = diff_signals(request.get("source"), review, flags)
        models = request.get("models", {"astra": ASTRA})
        require(
            isinstance(models, dict)
            and all(
                family in {"luna", "sol", "astra"}
                and isinstance(model, str)
                and model.strip()
                for family, model in models.items()
            ),
            "Use available full model IDs by family",
        )
        db.execute(
            "UPDATE workflow SET models=? WHERE run_id=?", (json.dumps(models), run_id)
        )
        phase = wave = "initial"
    else:
        require(command == "next", "Expected plan, reflect or next")
        require(
            phase in {"coverage", "gap", "verify", "correction"},
            "Unexpected review phase",
        )
        models = json.loads(review["models"])
        if phase in {"verify", "correction"} and not request:
            db.execute("UPDATE workflow SET phase='decide' WHERE run_id=?", (run_id,))
            return {"phase": "decide", "dispatch": [], "remaining": available}
        if phase == "coverage":
            considered = json.loads(review["considered"])
            used = request.get("used", [])
            require(
                isinstance(used, list)
                and all(
                    type(index) is int and 0 <= index < len(considered)
                    for index in used
                ),
                "Unknown lesson index",
            )
            applied = [considered[index] for index in sorted(set(used))]
            db.execute(
                "UPDATE workflow SET applied=? WHERE run_id=?",
                (json.dumps(applied), run_id),
            )
        if phase == "verify":
            role = phase = "correction"
            priority = scenarios(request.get("priority", []))
            require(
                flags.get("dedicated_checks" if priority else "corrections", True),
                "Requested verification feature disabled",
            )
            require(
                not priority or not request.get("corrections"),
                "Choose priority IDs or corrections",
            )
            for defect_id in priority:
                require(
                    db.execute(
                        "SELECT 1 FROM candidates WHERE run_id=? AND defect_id=?",
                        (run_id, defect_id),
                    ).fetchone(),
                    "Unknown defect ID",
                )
            assignments = (
                [
                    f"Independently test only claim {key}. Check the trigger and counterexamples."
                    for key in priority[:available]
                ]
                if priority
                else scenarios(request.get("corrections"))
            )
            require(assignments, "No flexible turn or no disagreement specified")
        else:
            require(phase != "correction", "Only one correction wave is allowed")
            gaps = scenarios(request.get("gaps", []))
            if phase == "coverage" and flags.get("scenario_coverage"):
                missing_actions = scenario_gaps(db, run_id)
                gaps = list(dict.fromkeys([*gaps, *missing_actions]))
                if (
                    review["level"] == "high"
                    and compare_revisions
                    and flags.get("recheck_success")
                    and flags.get("gap_discovery")
                    and len(gaps) < spare
                ):
                    # Send only the planned input. Keep the first reviewer's conclusion private.
                    passed = db.execute(
                        """SELECT p.scenario FROM scenario_plans p
                           JOIN scenario_checks c USING(run_id,scenario)
                           WHERE p.run_id=? AND json_extract(p.case_input,'$.goal') IS NOT NULL
                           GROUP BY p.scenario,p.priority HAVING count(*)=1 AND min(c.status)='passed'
                           ORDER BY p.priority""",
                        (run_id,),
                    )
                    recheck = next(
                        (name for (name,) in passed if name not in gaps), None
                    )
                    if recheck:
                        gaps.append(recheck)
            if (
                phase == "coverage"
                and gaps
                and spare > 0
                and flags.get("gap_discovery", True)
            ):
                phase = wave = "gap"
                assignments = gaps[:spare]
                if flags.get("scenario_batching"):
                    extra_actions = batch_scenarios(
                        assignments, gaps[spare:], missing_actions
                    )
            elif not budget["verifiers"]:
                phase, assignments = "decide", []
            else:
                phase, role = "verify", "verifier"
                assignments = [
                    "Challenge each current claim against guards and counterexamples",
                    "Independently reproduce each claim or trace another caller",
                ][: len(budget["verifiers"])]

    require(len(assignments) <= available, "Review budget exhausted")
    selected = request.get("checks", {})
    require(isinstance(selected, dict), "Map finder pass IDs to check names")
    allowed = (
        {f"{phase}-{index + 1}" for index in range(len(assignments))}
        if role == "finder"
        else set()
    )
    require(selected.keys() <= allowed, "Select checks for dispatched finders only")
    required = request.get("required_checks", {})
    require(
        isinstance(required, dict) and required.keys() <= allowed,
        "Map required checks to dispatched finders",
    )
    require(
        not required or flags.get("assignment_recovery"), "Assignment recovery disabled"
    )
    dispatch = []
    cases = {}
    if compare_revisions and role == "finder":
        cases = {
            name: {"scenario": name, **json.loads(case_input)}
            for name, case_input in db.execute(
                """SELECT scenario,case_input FROM scenario_plans
                   WHERE run_id=? AND case_input IS NOT NULL ORDER BY priority""",
                (run_id,),
            )
        }
    if phase == "gap" and review["level"] == "high" and flags.get("alternate_states"):
        for name, state, action in db.execute(
            """SELECT scenario,initial_state,action FROM scenario_checks
               JOIN current_passes USING(run_id,pass_id) WHERE run_id=? AND original='initial-1' AND status='blocked'""",
            (run_id,),
        ):
            cases.setdefault(
                name,
                {
                    "scenario": name,
                    "initial_state": json.loads(state),
                    "action": action,
                },
            )
    initial_cases = list(cases) if phase == "initial" else []
    requested_model, requested_effort = worker_settings(models, review["level"])
    for index, assignment in enumerate(assignments):
        pass_id = f"{phase}-{index + 1}"
        cues = []
        case_names = initial_cases[index : index + 1]
        if assignment == recheck:
            case_names = [recheck]
            cues.append("recheck_success")
        elif assignment in missing_actions:
            case_names = [assignment, *extra_actions.get(assignment, [])]
        assigned_cases = [cases[name] for name in case_names if name in cases]
        if phase == "initial" and review["level"] == "high":
            if budget.get("profile"):
                cues.append(budget["profile"])
            if (
                flags.get("technical_specialties")
                and flags.get("specialized_finders")
                and len(assignments) == 4
            ):
                cues.append(list(HIGH_SPECIALTIES)[index])
            if index == 0 and flags.get("alternate_states"):
                cues.append("alternate_states")
        if phase == "initial" and index == 0 and flags.get("user_scenario"):
            if flags.get("independent_scenarios") and not (
                assigned_cases and "alternate_states" in cues
            ):
                cues.append("independent_scenarios")
            cues.append(
                "scenario_review" if flags.get("scenario_review") else "user_scenario"
            )
        if (
            assignment in missing_actions
            and flags.get("user_scenario")
            and flags.get("scenario_review")
        ):
            cues.append("scenario_review")
        if "scenario_review" in cues and flags.get("single_change_scenario"):
            cues.append("single_change_scenario")
        if "scenario_review" in cues and flags.get("behavior_inventory"):
            cues.append("behavior_inventory")
        if flags.get("scenario_coverage") and (
            assignment in missing_actions or pass_id == "initial-1" or assigned_cases
        ):
            cues.append("scenario_coverage")
            if compare_revisions:
                cues.append("revision_comparison")
        if phase == "initial" and index == min(1, len(assignments) - 1):
            cues.extend(key for key in signals if key != "scan_limit")
            if flags.get("base_rules"):
                cues.append("base_rules")
        if (
            phase == "initial"
            and index == len(assignments) - 1
            and flags.get("interaction_parity")
        ):
            cues.append("interaction_parity")
        db.execute(
            """INSERT INTO passes(run_id,pass_id,role,context_mode,discovery_wave,assignment,
               harness,requested_model,requested_effort,prior_findings_seen)
               VALUES(?,?,?,'goldfish',?,?,'Codex',?,?,?)""",
            (
                run_id,
                pass_id,
                role,
                wave,
                assignment,
                requested_model,
                requested_effort,
                role != "finder",
            ),
        )
        if priority:
            db.execute(
                "INSERT INTO dedicated_checks VALUES(?,?,?)",
                (run_id, pass_id, priority[index]),
            )
        dispatch.append(
            {
                **({"defect_id": priority[index]} if priority else {}),
                "pass_id": pass_id,
                "role": role,
                "assignment": assignment,
                **(
                    {"shared_plan": assignments}
                    if role == "finder" and not flags.get("isolated_assignments", True)
                    else {}
                ),
                "model": requested_model,
                "effort": requested_effort,
                "fork_turns": "none",
            }
        )
        checks = scenarios(selected.get(pass_id, []))
        require(set(checks) <= CHECKS.keys(), "Unknown planning check")
        if (
            role == "finder"
            and flags.get("design_review")
            and flags.get("simplification")
            and ("simplification" in checks or not flags.get("targeted_checks"))
        ):
            cues.append("design_review")
        job = dispatch[-1]
        if assigned_cases:
            job["scenario_cases"] = assigned_cases
        unstructured_extras = [
            name for name in extra_actions.get(assignment, []) if name not in cases
        ]
        if unstructured_extras:
            job["additional_scenarios"] = unstructured_extras
        if assignment in extra_actions:
            cues.append("scenario_batching")
        if flags.get("assignment_recovery"):
            if assignment in missing_actions and not assigned_cases:
                job["required_scenarios"] = [assignment, *unstructured_extras]
            obligations = list(scenarios(required.get(pass_id, [])))
            obligations.extend(
                key for key in checks if flags.get(key) and key not in obligations
            )
            if obligations:
                job["required_checks"] = obligations
            spec = {"job": job, "checks": checks, "cues": cues}
            db.execute(
                "INSERT INTO assignment_specs VALUES(?,?,?)",
                (run_id, pass_id, json.dumps(spec)),
            )
        job["prompt"] = briefs.build(db, review, job, budget, flags, checks, cues)
    db.execute("UPDATE workflow SET phase=? WHERE run_id=?", (phase, run_id))
    return {
        "phase": phase,
        **({"diff_signals": signals} if signals else {}),
        "without_dedicated_check": priority[available:],
        "dispatch": dispatch,
        **{key: budget[key] for key in ("calls", "words") if key in budget},
        "remaining": available - len(assignments),
    }


def recorder(command, run_id, payload):
    args = ["node", str(Path(__file__).with_name("review.mjs")), command]
    if run_id:
        args.append(run_id)
    result = subprocess.run(
        args, input=json.dumps(payload), text=True, capture_output=True, check=False
    )
    require(result.returncode == 0, result.stderr.strip())
    return json.loads(result.stdout)


def worker_events(workers):
    require(isinstance(workers, list) and workers, "Submit a list of worker results")
    events = []
    for worker in workers:
        require(
            isinstance(worker, dict) and worker.get("pass_id") and worker.get("status"),
            "Supply pass_id and status",
        )
        result = worker.copy()
        candidates = result.pop("candidates", [])
        checks = result.pop("checks", [])
        observations = result.pop("scenarios", [])
        events.append({**result, "table": "results"})
        for table, rows in (
            ("candidates", candidates),
            ("checks", checks),
            ("scenario_checks", observations),
        ):
            require(isinstance(rows, list), f"Supply a list of {table}")
            for index, row in enumerate(rows, 1):
                require(isinstance(row, dict), "Supply an object per claim or check")
                event = {**row, "pass_id": worker["pass_id"], "table": table}
                if table == "candidates":
                    event["candidate_id"] = f"{worker['pass_id']}-{index}"
                events.append(event)
    return events


def guide(section):
    if section in CHECKS:
        return CHECKS[section]
    source = (
        Path(__file__).resolve().parents[1] / "references/review-record.md"
    ).read_text()
    headings = {
        "start": "1. Start",
        "plan": "Initial discovery",
        "coverage": "Coverage and reflection",
        "decide": "Verify and decide",
        "conflict": "Resolve conflicting",
        "finish": "3. Finish",
        "feedback": "4. Add",
        "stats": "Review statistics",
        "settings": "Run settings",
        "fields": "Finding fields",
        "questions": "Open questions",
        "metrics": "Context measurements",
        "scenarios": "Scenario evidence",
        "compare": "Compare pinned revisions",
        "notes": "Private project references",
    }
    require(section in headings, f"Choose from {', '.join(headings)}")
    lines = source.splitlines()
    start = next(
        index
        for index, line in enumerate(lines)
        if line.startswith("#") and line.lstrip("# ").startswith(headings[section])
    )
    end = next(
        (
            index
            for index in range(start + 1, len(lines))
            if lines[index].startswith("##")
        ),
        len(lines),
    )
    return "\n".join(lines[start:end])


def run(command, run_id, request):
    if command == "start":
        require(isinstance(request, dict), "Supply start fields")
        require(
            request.get("mode", "standard") in {"standard", "blind"},
            "Expected standard or blind mode",
        )
        info = recorder(
            "start", None, {"mode": "standard", "level": "medium", **request}
        )
        flags = info.pop("features")
        info["disabled"] = [name for name, value in flags.items() if not value]
        info["planning_checks"] = [key for key in CHECKS if flags[key]]
        if flags.get("scenario_coverage"):
            info["scenario_coverage"] = (
                "Plan ranked scenarios or [] if none apply. See guide scenarios."
            )
            if flags.get("revision_comparison"):
                info["revision_comparison"] = bool(revision_comparison(request, flags))
                if info["revision_comparison"]:
                    info["scenario_coverage"] = (
                        "Plan ranked cases with scenario, initial_state and action, or []. "
                        "See guide compare."
                    )
                    if flags.get("outcome_contract"):
                        info["scenario_coverage"] += (
                            " Include goal from caller intent. Start before revisions diverge. "
                            "Put the ordered steps in action. Supply basis for each checked goal."
                        )
            if (
                flags.get("behavior_inventory")
                and flags.get("scenario_review")
                and flags.get("user_scenario")
            ):
                info["scenario_coverage"] += (
                    " Read changed and removed conditions first. Plan concrete input → action cases across distinct caller-visible effects. "
                    "Include existing states that skip a new path. Rank by impact and keep technical risks assigned."
                )
        if profile := info["budget"].get("profile"):
            info["round_focus"] = (
                PROFILES[profile] + " Rank cases for this focus within scope."
            )
        if request.get("level") == "high" and flags.get("alternate_states"):
            info["alternate_states"] = (
                "Require a second reachable state from initial-1. See guide scenarios."
            )
        if "notes" in info:
            info["notes"] = list(info["notes"])
        return info
    require(run_id, "Supply a run ID")
    if command in {"record", "finish", "notes", "export", "stats"}:
        return recorder(command, run_id, request)
    if command == "submit":
        recorder("record", run_id, worker_events(request))
        command, request = "advance", {}
    require(isinstance(request, dict), "Supply a JSON object")
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    path = data / "multi-agent-review/reviews.sqlite3"
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=rw", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        with db:
            db.execute("BEGIN IMMEDIATE")
            response = schedule(db, command, run_id, request)
            if not response.get("pending") and response.get("phase") in {
                "coverage",
                "gap",
                "verify",
                "correction",
                "decide",
            }:
                partial = [
                    dict(r)
                    for r in db.execute(
                        """SELECT pass_id, assignment, gaps AS reason FROM current_passes JOIN results USING(run_id,pass_id)
                       WHERE run_id=? AND role='finder' AND status='partial'""",
                        (run_id,),
                    )
                ]
                if partial:
                    response["partial_finders"] = [item["pass_id"] for item in partial]
                    response["blockers"] = partial
                if db.execute(
                    "SELECT json_extract(features,'$.scenario_coverage') FROM runs WHERE run_id=?",
                    (run_id,),
                ).fetchone()[0]:
                    response["scenario_gaps"] = scenario_gaps(db, run_id)
            if response.get("phase") == "decide":
                response["conflicts"] = [
                    row[0]
                    for row in db.execute(
                        "SELECT defect_id FROM verifier_conflicts WHERE run_id=? ORDER BY defect_id",
                        (run_id,),
                    )
                ]
            return response


def main():
    command, *args = sys.argv[1:]
    run_id = args[0] if args else None
    if command == "guide":
        print(guide(run_id))
        return
    request = (
        {}
        if command in {"reflect", "advance", "export", "stats"}
        else json.load(sys.stdin)
    )
    print(json.dumps(run(command, run_id, request), ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, sqlite3.Error) as error:
        sys.exit(str(error))
