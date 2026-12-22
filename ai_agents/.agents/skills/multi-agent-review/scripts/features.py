"""Read a flat YAML boolean map once per review. No third-party runtime dependencies."""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CHECKS = {
    "end_to_end_trace": "Trace inputs through writes to downstream readers. Include existing data.",
    "test_quality": "Which assertion would fail if the requested behavior broke? Identify missing coverage.",
    "concurrency": "Vary the order of overlapping operations and test interruption and recovery.",
    "simplification": "Check duplicate rules, needless layers and speculative options. Show a concrete maintenance cost and how to preserve behavior.",
    "migration_order": "Migration order — can each reader and writer run before, during and after the migration?",
    "rollback": "Rollback — can the previous version use state written by the new version?",
    "mixed_versions": "Mixed versions — can old and new instances exchange data during rollout?",
    "production_settings": "Effective production settings — which values apply after defaults, overrides and feature flags? Identify missing evidence.",
}
SWITCHES = set(CHECKS) | {
    "flexible_limits",
    "assignment_recovery",
    "outcome_contract",
    "recheck_success",
    "interaction_parity",
    "design_review",
    "base_rules",
    "technical_specialties",
    "alternate_states",
    "round_profiles",
    "user_scenario",
    "scenario_review",
    "behavior_inventory",
    "scenario_batching",
    "single_change_scenario",
    "independent_scenarios",
    "scenario_coverage",
    "revision_comparison",
    "test_reload",
    "private_import",
    "conditional_kwargs",
    "verify_partial_finders",
    "specialized_finders",
    "isolated_assignments",
    "multiple_finders",
    "project_notes",
    "recurring_focus",
    "project_history",
    "component_history",
    "gap_discovery",
    "independent_verification",
    "second_verifier",
    "dedicated_checks",
    "corrections",
    "verdict_resolutions",
    "out_of_scope_suggestions",
    "targeted_checks",
    "deferred_history",
}


def parse_flags(text):
    """Only accept the documented YAML subset. Reject ambiguous or duplicate entries."""
    flags = {}
    for number, line in enumerate(text.splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        match = re.fullmatch(r"([a-z_]+):[ ]+(true|false)(?:[ ]+#.*)?[ ]*", line)
        if not match:
            raise ValueError(f"Expected name: true or name: false on line {number}")
        key, value = match.groups()
        if key in flags:
            raise ValueError(f"Duplicate feature: {key}")
        flags[key] = value == "true"
    return flags


def settings(defaults, override=None):
    flags = parse_flags(defaults)
    if override is not None:
        changes = parse_flags(override.read_text())
        # Older private profiles can still contain the retired routing switches.
        changes.pop("model_diversity", None)
        changes.pop("high_sol_only", None)
        unknown = changes.keys() - flags.keys()
        if unknown:
            raise ValueError(f"Unknown feature: {sorted(unknown)}")
        flags.update(changes)
    return flags


def budget_for(level, flags):
    budget = json.loads((ROOT / "scripts/budgets.json").read_text())[level]
    # Disabling a worker must not turn its reserved slot into an extra search.
    spare = budget["turns"] - len(budget["finders"]) - len(budget["verifiers"])
    if not flags.get("multiple_finders", True):
        budget["finders"] = budget["finders"][:1]
    if not flags.get("second_verifier", True):
        budget["verifiers"] = budget["verifiers"][:1]
    if not flags.get("independent_verification", True):
        budget["verifiers"] = []
    budget["turns"] = len(budget["finders"]) + len(budget["verifiers"]) + spare
    if flags.get("flexible_limits"):
        budget.pop("calls")
        budget.pop("words")
    if flags.get("assignment_recovery"):
        budget["retries_per_assignment"] = 2
    return budget


HIGH_SPECIALTIES = {
    "outcomes": "User actions, business rules and boundary cases",
    "resources": "SQL, performance and work per caller",
    "lifecycle": "Data integrity, lifecycle and recovery",
    "parity": "Equivalent operations and behavioral regressions",
}

PROFILES = {
    "correctness": "Prioritize ordinary caller actions and observable outcomes.",
    "cost": "Prioritize work done for small results on large inputs and repeated calls.",
    "recovery": "Prioritize unusual reachable states, recovery and equivalent operations.",
}


def configuration(level, override, series_round=1):
    flags = settings(
        (ROOT / "features.yaml").read_text(), override if override.exists() else None
    )
    if flags.keys() != SWITCHES:
        raise ValueError(
            f"Unexpected or missing defaults: {sorted(flags.keys() ^ SWITCHES)}"
        )
    budget = budget_for(level, flags)
    specialties = {
        1: ["Highest-impact requirement, callers and code quality"],
        2: [
            "User outcomes, business rules and callers",
            "Code quality, state and recovery",
        ],
        4: [
            "User outcomes and business rules",
            "Code quality and callers",
            "Stored state, failures and recovery",
            "Cross-cutting regressions",
        ],
    }
    if level == "high":
        if flags["technical_specialties"]:
            specialties[4] = list(HIGH_SPECIALTIES.values())
        if flags["round_profiles"]:
            budget["profile"] = list(PROFILES)[(series_round - 1) % len(PROFILES)]
    return {
        "features": flags,
        "budget": budget,
        "specialties": specialties[len(budget["finders"])]
        if flags["specialized_finders"]
        else [],
        "planning_checks": [text for key, text in CHECKS.items() if flags[key]],
    }


if __name__ == "__main__":
    try:
        print(
            json.dumps(
                configuration(
                    sys.argv[1],
                    Path(sys.argv[2]),
                    int(sys.argv[3]) if len(sys.argv) > 3 else 1,
                )
            )
        )
    except (OSError, KeyError, ValueError) as error:
        sys.exit(str(error))
