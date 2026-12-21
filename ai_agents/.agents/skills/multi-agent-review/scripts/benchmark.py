"""Replay trusted skill revisions on fixed Git snapshots. Live model calls are opt-in."""

import argparse
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
from collections import Counter
from contextlib import closing
from pathlib import Path

from features import settings

SKILL = Path(__file__).resolve().parents[1]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def git(repo, *args, data=None):
    return subprocess.run(
        ["git", "-C", repo, *args], input=data, stdout=subprocess.PIPE, check=True
    ).stdout


def revision(repo, ref):
    return (
        git(repo, "rev-parse", "--verify", "--end-of-options", ref + "^{commit}")
        .decode()
        .strip()
    )


def snapshot(case, target):
    """Copy just the two trees. Later fixes and remote refs must stay out of the replay."""
    repo = Path(case["repo"]).expanduser()
    base, head = case["base"], case["head"]
    require(
        all(
            re.fullmatch("[0-9a-f]{40,64}", ref) and revision(repo, ref) == ref
            for ref in (base, head)
        ),
        "Pin full base and head commit IDs",
    )
    target.mkdir()
    git(target, "init", "-q")
    objects = git(
        repo, "rev-list", "--objects", "--no-object-names", "--no-walk", base, head
    )
    pack = git(repo, "pack-objects", "--stdout", data=objects)
    git(target, "index-pack", "--stdin", data=pack)
    (target / ".git/shallow").write_text(f"{base}\n{head}\n")
    git(target, "checkout", "--quiet", "--detach", head)


def copy_skill(commit, target):
    prefix = git(SKILL, "rev-parse", "--show-prefix").decode().strip()
    for name in (
        git(SKILL, "ls-tree", "-r", "--name-only", commit, "--", ".")
        .decode()
        .splitlines()
    ):
        if name in {"SKILL.md", "features.yaml"} or name.startswith(
            ("references/", "scripts/", "agents/")
        ):
            if "test" in Path(name).name or name in {
                "scripts/benchmark.py",
                "references/evidence.md",
                "references/benchmark.md",
            }:
                continue
            path = target / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(git(SKILL, "show", f"{commit}:{prefix}{name}"))
    require(
        (target / "scripts/workflow.py").is_file(),
        "Select a revision with blind review support",
    )
    # Same ordered inputs as review.mjs start(). Detect accidental use of the installed skill.
    digest = hashlib.sha256()
    for name in (
        "SKILL.md",
        "references/review-record.md",
        "scripts/review.mjs",
        "scripts/schema.sql",
        "scripts/budgets.json",
        "scripts/workflow.py",
        "scripts/history.py",
    ):
        digest.update((target / name).read_bytes())
    if (target / "features.yaml").exists():
        for name in ("features.yaml", "scripts/features.py"):
            digest.update((target / name).read_bytes())
    if (target / "scripts/briefs.py").exists():
        digest.update((target / "scripts/briefs.py").read_bytes())
    return digest.hexdigest()


def profile(commit, override):
    if not git(SKILL, "ls-tree", "--name-only", commit, "--", "features.yaml"):
        require(override is None, "This revision predates feature flags")
        return None
    prefix = git(SKILL, "rev-parse", "--show-prefix").decode().strip()
    return settings(
        git(SKILL, "show", f"{commit}:{prefix}features.yaml").decode(), override
    )


def blind_features(flags, level):
    """Ignore switches that cannot affect discovery in this blind run."""
    active = {key for key, enabled in (flags or {}).items() if enabled}
    active -= {
        "project_notes",
        "recurring_focus",
        "project_history",
        "component_history",
        "deferred_history",
    }
    if "user_scenario" not in active:
        active -= {"scenario_review", "independent_scenarios"}
    if "scenario_review" not in active:
        active -= {"behavior_inventory", "single_change_scenario"}
    if level != "high" or "independent_verification" not in active:
        active.discard("second_verifier")
    if level == "low":
        active -= {"multiple_finders", "gap_discovery"}
    if not {"gap_discovery", "scenario_coverage"} <= active:
        active.discard("scenario_batching")
    if "scenario_coverage" not in active:
        active.discard("revision_comparison")
    if level != "high":
        active.discard("high_sol_only")
    if (
        level != "high"
        or not {"gap_discovery", "revision_comparison", "outcome_contract"} <= active
    ):
        active.discard("recheck_success")
    if "simplification" not in active:
        active.discard("design_review")
    if level == "low" or "independent_verification" not in active:
        active -= {"dedicated_checks", "corrections"}
    if not active.intersection({"multiple_finders", "gap_discovery"}):
        active.discard("isolated_assignments")
    return active


def report(database, case, level):
    with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        reviews = db.execute(
            "SELECT * FROM runs JOIN workflow USING(run_id)"
        ).fetchall()
        require(len(reviews) == 1, "Expected a single scheduled run")
        review = reviews[0]
        require(
            review["mode"] == "blind"
            and review["status"] == "complete"
            and review["stale"] == 0
            and review["prior_findings_seen"] == 0
            and review["level"] == level
            and review["phase"] == "decide"
            and all(review[key] == case[key] for key in ("project", "scope"))
            and review["base_sha"] == case["base"]
            and review["head_sha"] == case["head"],
            "Run incomplete, stale, exposed or on a different snapshot",
        )
        findings = db.execute(
            """
            SELECT defect_id, trigger, impact, evidence, group_concat(location, char(10)) AS locations
            FROM findings JOIN candidates USING(run_id,defect_id)
            WHERE run_id=? AND verdict='confirmed' AND reported=1 AND scope_status='in_scope'
            GROUP BY defect_id ORDER BY defect_id""",
            (review["run_id"],),
        )
        workers = db.execute(
            """SELECT pass_id, requested_model, requested_effort, actual_model,
                      model_version, actual_effort, peak_input_tokens, context_limit_tokens
               FROM results JOIN passes USING(run_id,pass_id)
               WHERE run_id=? AND role<>'coordinator' ORDER BY pass_id""",
            (review["run_id"],),
        ).fetchall()
        workers = [dict(row) for row in workers]
        if db.execute(
            "SELECT 1 FROM sqlite_master WHERE name='brief_metrics'"
        ).fetchone():
            metrics = {
                row["pass_id"]: dict(row)
                for row in db.execute(
                    "SELECT pass_id,instruction_tokens,brief_tokens,brief_bytes FROM brief_metrics WHERE run_id=?",
                    (review["run_id"],),
                )
            }
            for worker in workers:
                worker.update(metrics.get(worker["pass_id"], {}))
        coverage = None
        features = json.loads(dict(review).get("features") or "null")
        if features and features.get("scenario_coverage"):
            paired_count = (
                """, count(priority) FILTER(WHERE EXISTS (
                  SELECT 1 FROM scenario_checks s WHERE s.run_id=scenario_coverage.run_id
                  AND s.scenario=scenario_coverage.scenario AND s.base_actual IS NOT NULL
                  AND s.status IN ('passed','failed'))) AS paired_checked"""
                if features.get("revision_comparison")
                else ", NULL AS paired_checked"
            )
            coverage = dict(
                db.execute(
                    f"""SELECT count(priority) AS planned, count(priority) FILTER(WHERE checked=1) AS checked,
                          count(*) FILTER(WHERE priority IS NULL) AS additional
                          {paired_count}
                   FROM scenario_coverage WHERE run_id=?""",
                    (review["run_id"],),
                ).fetchone()
            )
        costs = db.execute(
            """SELECT CASE WHEN count(*)=count(cost_usd) THEN sum(cost_usd) END
            FROM results JOIN passes USING(run_id,pass_id)
            WHERE run_id=? AND role<>'coordinator'""",
            (review["run_id"],),
        ).fetchone()[0]
        return {
            "run_id": review["run_id"],
            "skill_version": dict(review).get("skill_version"),
            "features": features,
            "rules": review["rules_revision"],
            "worker_usd": costs,
            "scenario_coverage": coverage,
            "workers": workers,
            "findings": [dict(row) for row in findings],
        }


def replay(case, commit, model, level, live, flags=None):
    with tempfile.TemporaryDirectory(prefix="blind-review-") as temp:
        root = Path(temp).resolve()
        snapshot(case, root / "source")
        digest = copy_skill(commit, root / "reviewer")
        data = root / "data"
        data.mkdir(mode=0o700)
        if flags is not None:
            override = data / "multi-agent-review/var/features.yaml"
            override.parent.mkdir(parents=True)
            override.write_text(
                "".join(
                    f"{key}: {str(value).lower()}\n" for key, value in flags.items()
                )
            )
            require(
                settings((root / "reviewer/features.yaml").read_text(), override)
                == flags,
                "Feature profile does not match pinned skill",
            )
        if not live:
            return
        inputs = {key: case[key] for key in ("project", "scope", "base", "head")}
        prompt = f"""Run a single {level} read-only multi-agent review. Load reviewer/SKILL.md
and its local references only. Use the native agent workflow from that exact copy.
Use source/ as an immutable git snapshot. Use git diff BASE HEAD (two endpoints,
no merge-base). No external services, publishing, code execution from the patch or edits.
Use mode blind and prior_findings_seen false. Record scope and project verbatim.
Use the full base and head as base_sha and head_sha. Set XDG_DATA_HOME={data}
on all recorder and workflow commands. Use only this directory for review data.
Record the report via finish. No historical research. Inputs: {json.dumps(inputs)}"""
        start = time.monotonic()
        subprocess.run(
            [
                "codex",
                "exec",
                "--ephemeral",
                "--skip-git-repo-check",
                "--sandbox",
                "workspace-write",
                "--model",
                model,
                "-",
            ],
            cwd=root,
            input=prompt,
            text=True,
            env={**os.environ, "XDG_DATA_HOME": str(data)},
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            check=True,
            timeout=1800,
        )
        review = report(data / "multi-agent-review/reviews.sqlite3", case, level)
        require(review["features"] == flags, "Reviewer used different feature settings")
        require(
            review["rules"] == digest, "The reviewer loaded a different skill revision"
        )
        require(
            not git(root / "source", "status", "--porcelain")
            and revision(root / "source", "HEAD") == case["head"],
            "Reviewer changed snapshot",
        )
        return {**review, "seconds": round(time.monotonic() - start, 2)}


def matches(finding, label):
    locations = finding["locations"]
    paths = {
        location.split(":", 1)[0].removeprefix("./")
        for location in (
            locations.splitlines() if isinstance(locations, str) else locations
        )
    }
    text = " ".join(
        finding[key] for key in ("trigger", "impact", "evidence")
    ).casefold()
    return label["file"] in paths and all(
        any(term.casefold() in text for term in group) for group in label["signals"]
    )


def grade(case, review):
    """Labels stay outside the workspace. Ambiguous reports need adjudication."""
    labels = case["expected"]
    expected = {label["id"] for label in labels}
    require(
        len(expected) == len(labels) and None not in expected,
        "Duplicate or missing reference ID",
    )
    found, unresolved, false_alarms = set(), [], 0
    for finding in review["findings"]:
        if "judgment" in finding:
            key = finding["judgment"]
            if key is False:
                false_alarms += 1
                continue
            require(
                key in expected,
                "Unknown judgment. Add new valid cases to the reference set first",
            )
        else:
            possible = [label["id"] for label in labels if matches(finding, label)]
            if len(possible) != 1:
                unresolved.append(finding["defect_id"])
                continue
            key = possible[0]
        found.add(key)
    return {
        "found": sorted(found),
        "missed": sorted(expected - found),
        "unjudged": unresolved,
        "false_alarms": false_alarms,
    }


def compare(cases, trials):
    counts = {side: Counter() for side in ("baseline", "candidate")}
    rows, losses = [], []
    require(trials, "No trials")
    require(
        any(case["expected"] for case in cases.values()),
        "Need at least one known defect",
    )
    seen_runs = set()
    for trial in trials:
        require(set(trial) == set(cases), "Incomplete case set")
        for name, case in cases.items():
            row = {"case": name}
            for side, totals in counts.items():
                review = trial[name][side]
                run_id = review.get("run_id")
                require(isinstance(run_id, str) and run_id.strip(), "Missing run ID")
                run_id = run_id.strip()
                require(run_id not in seen_runs, f"Duplicate run ID: {run_id}")
                seen_runs.add(run_id)
                if review.get("seconds") is None:
                    totals["missing_time"] += 1
                else:
                    totals["seconds"] += review["seconds"]
                if review.get("worker_usd") is None:
                    totals["missing_costs"] += 1
                else:
                    totals["worker_usd"] += review["worker_usd"]
                score = grade(case, review)
                row[side] = score
                totals.update(
                    found=len(score["found"]),
                    expected=len(case["expected"]),
                    unjudged=len(score["unjudged"]),
                    false_alarms=score["false_alarms"],
                )
                for key in score["found"]:
                    totals[(name, key)] += 1
            rows.append(row)
    metrics = {}
    for side, totals in counts.items():
        hits = totals["found"]
        reported = hits + totals["false_alarms"]
        metrics[side] = {
            "recall": hits / totals["expected"] if totals["expected"] else None,
            "precision": hits / reported
            if reported and not totals["unjudged"]
            else None,
            "unjudged": totals["unjudged"],
            "false_alarms": totals["false_alarms"],
            "worker_usd": None if totals["missing_costs"] else totals["worker_usd"],
            "worker_usd_per_matched_defect": totals["worker_usd"] / hits
            if hits and not totals["missing_costs"] and not totals["unjudged"]
            else None,
            "seconds": None if totals["missing_time"] else round(totals["seconds"], 2),
        }
    for key, hits in counts["baseline"].items():
        if (
            isinstance(key, tuple)
            and hits > len(trials) / 2
            and counts["candidate"][key] == 0
        ):
            losses.append(key)
    before, after = metrics["baseline"], metrics["candidate"]
    if (
        before["unjudged"]
        or after["unjudged"]
        or len(trials) < 3
        or (before["recall"] == after["recall"] == 0)
    ):
        status = "inconclusive"
    elif (
        losses
        or (before["recall"] is not None and after["recall"] < before["recall"])
        or (
            before["precision"] is not None
            and after["precision"] is not None
            and after["precision"] < before["precision"]
        )
        or (
            before["precision"] is None
            and after["false_alarms"] > before["false_alarms"]
        )
    ):
        status = "regression"
    else:
        status = "pass"
    return {"status": status, "metrics": metrics, "lost_cases": losses, "scores": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("suite", type=Path)
    parser.add_argument("--baseline")
    parser.add_argument("--candidate", default="HEAD")
    parser.add_argument("--baseline-features", type=Path)
    parser.add_argument("--candidate-features", type=Path)
    parser.add_argument("--model")
    parser.add_argument("--level", choices=["low", "medium", "high"], default="medium")
    parser.add_argument("--runs", type=int, default=1)
    parser.add_argument("--output", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--live", action="store_true")
    mode.add_argument("--score", type=Path)
    args = parser.parse_args()
    cases = json.loads(args.suite.read_text())
    require(
        isinstance(cases, dict) and cases and args.runs > 0,
        "Supply cases and a positive trial count",
    )
    for case in cases.values():
        require(
            all(
                isinstance(case[key], str) and case[key].strip()
                for key in ("repo", "base", "head", "scope", "project")
            ),
            "Incomplete replay case",
        )
        require(
            isinstance(case["expected"], list), "Expected a list of reference findings"
        )
        for label in case["expected"]:
            require(
                isinstance(label["id"], str)
                and label["id"]
                and isinstance(label["file"], str)
                and label["file"]
                and isinstance(label["signals"], list)
                and len(label["signals"]) >= 2
                and all(
                    isinstance(group, list)
                    and group
                    and all(isinstance(term, str) and term.strip() for term in group)
                    for group in label["signals"]
                ),
                "Each reference needs a file and at least two groups of alternative terms",
            )
        grade(case, {"findings": []})
    fingerprint = hashlib.sha256(json.dumps(cases, sort_keys=True).encode()).hexdigest()
    if args.score:
        require(
            not args.baseline_features and not args.candidate_features,
            "Rescore uses recorded features",
        )
        record = json.loads(args.score.read_text())
        require(record["suite"] == fingerprint, "Suite changed since replay")
    else:
        require(args.baseline, "Supply --baseline COMMIT")
        commits = {
            key: revision(SKILL, ref)
            for key, ref in [("baseline", args.baseline), ("candidate", args.candidate)]
        }
        profiles = {
            "baseline": profile(commits["baseline"], args.baseline_features),
            "candidate": profile(commits["candidate"], args.candidate_features),
        }
        require(
            commits["baseline"] != commits["candidate"]
            or blind_features(profiles["baseline"], args.level)
            != blind_features(profiles["candidate"], args.level),
            "Select different revisions or features active in this blind review",
        )
        if args.live:
            require(
                args.model and args.output and not args.output.exists(),
                "Live runs need --model and a new private --output file",
            )
        record = {
            "suite": fingerprint,
            "commits": commits,
            "features": profiles,
            "model": args.model,
            "level": args.level,
            "trials": [],
        }
        for index in range(args.runs if args.live else 1):
            trial = {}
            for name, case in cases.items():
                trial[name] = {}
                for side in (
                    ["candidate", "baseline"]
                    if index % 2
                    else ["baseline", "candidate"]
                ):
                    trial[name][side] = replay(
                        case,
                        commits[side],
                        args.model,
                        args.level,
                        args.live,
                        profiles[side],
                    )
            record["trials"].append(trial)
        if not args.live:
            print(
                json.dumps(
                    {
                        "snapshots_verified": list(cases),
                        "commits": commits,
                        "features": profiles,
                        "model_calls": 0,
                    }
                )
            )
            return 0
        with args.output.open("x") as output:
            json.dump(record, output, indent=2)
    summary = compare(cases, record["trials"])
    summary["features"] = record.get("features")
    print(json.dumps(summary, indent=2))
    return {"pass": 0, "regression": 1, "inconclusive": 2}[summary["status"]]


if __name__ == "__main__":
    os.umask(0o077)
    try:
        sys.exit(main())
    except (
        ValueError,
        KeyError,
        TypeError,
        OSError,
        subprocess.SubprocessError,
        sqlite3.Error,
    ) as error:
        print(
            f"Benchmark incomplete: {error}"
            if not isinstance(error, subprocess.SubprocessError)
            else "Benchmark incomplete: command failed or timed out",
            file=sys.stderr,
        )
        sys.exit(2)
