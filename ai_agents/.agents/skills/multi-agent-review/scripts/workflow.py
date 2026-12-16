"""Reserve each review wave atomically. The Codex coordinator launches native workers."""

import json
import os
import sqlite3
import sys
from contextlib import closing
from pathlib import Path, PurePosixPath

from history import lessons


def require(condition, message):
    if not condition:
        raise ValueError(message)


def scenarios(values):
    require(isinstance(values, list), "Provide an ordered list of scenarios")
    require(
        all(isinstance(value, str) and value.strip() for value in values),
        "Empty scenario",
    )
    require(len(set(values)) == len(values), "Duplicate scenarios")
    return values


def schedule(db, command, run_id, request):
    review = db.execute(
        "SELECT * FROM runs JOIN workflow USING(run_id) WHERE run_id=?", (run_id,)
    ).fetchone()
    require(review, "Start a standard or blind review first")
    phase = review["phase"]
    flags = json.loads(dict(review).get("features") or "{}")
    paths = [
        row[0]
        for row in db.execute("SELECT path FROM review_paths WHERE run_id=?", (run_id,))
    ]
    if not flags.get("component_history", True):
        paths = []
    history = flags.get("project_history", True)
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
        """SELECT pass_id, status, worker_id FROM passes LEFT JOIN results USING(run_id,pass_id)
           WHERE run_id=? AND role<>'coordinator' ORDER BY passes.rowid""",
        (run_id,),
    ).fetchall()
    pending = [worker["pass_id"] for worker in workers if worker["status"] is None]
    if pending:
        return {"phase": phase, "pending": pending, "dispatch": []}
    if any(worker["status"] != "complete" for worker in workers):
        return {"phase": "partial", "reason": "Incomplete worker", "dispatch": []}
    identities = {worker["worker_id"] for worker in workers}
    require(
        None not in identities and len(identities) == len(workers),
        "Need independent workers",
    )
    available = budget["turns"] - len(workers)
    spare = available - len(budget["verifiers"])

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
        return {
            "phase": "coverage",
            "flexible_turns": spare,
            "coordinator_only": hints,
            "focus": review["focus"],
            "focus_count": review["focus_count"],
        }

    role, wave = "finder", None
    priority = []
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
        models = request.get("models", {})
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
            gaps = scenarios(request.get("gaps"))
            if (
                phase == "coverage"
                and gaps
                and spare > 0
                and flags.get("gap_discovery", True)
            ):
                phase = wave = "gap"
                assignments = gaps[:spare]
            elif not budget["verifiers"]:
                phase, assignments = "decide", []
            else:
                phase, role = "verify", "verifier"
                assignments = [
                    "Challenge each current claim against guards and counterexamples",
                    "Independently reproduce each claim or trace another caller",
                ][: len(budget["verifiers"])]

    require(len(assignments) <= available, "Review budget exhausted")
    dispatch = []
    families = budget["finders" if role == "finder" else "verifiers"]
    for index, assignment in enumerate(assignments):
        pass_id = f"{phase}-{index + 1}"
        requested_model = next(iter(models.values()), None)
        if flags.get("model_diversity", True):
            requested_model = (
                models.get(families[index % len(families)]) or requested_model
            )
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
                review["level"],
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
                "effort": review["level"],
                "fork_turns": "none",
            }
        )
    db.execute("UPDATE workflow SET phase=? WHERE run_id=?", (phase, run_id))
    return {
        "phase": phase,
        "without_dedicated_check": priority[available:],
        "dispatch": dispatch,
        "calls": budget["calls"],
        "words": budget["words"],
        "remaining": available - len(assignments),
    }


def main():
    command, run_id = sys.argv[1:]
    request = {} if command == "reflect" else json.load(sys.stdin)
    require(isinstance(request, dict), "Supply a JSON object")
    data = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    path = data / "multi-agent-review/reviews.sqlite3"
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=rw", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        with db:
            db.execute("BEGIN IMMEDIATE")
            response = schedule(db, command, run_id, request)
    print(json.dumps(response, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, sqlite3.Error) as error:
        sys.exit(str(error))
