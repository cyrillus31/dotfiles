"""Derive a small, private checklist from this project's recorded reviews."""

import sqlite3
from pathlib import PurePosixPath


def lessons(
    db: sqlite3.Connection, project: str, exclude_run: str, paths=()
) -> list[dict]:
    """Recompute on access so later feedback can remove a bad recommendation."""
    files = {PurePosixPath(path) for path in paths}
    directories = {path.parent for path in files if len(path.parts) > 1}

    def proximity(location):
        path = PurePosixPath(location.split(":", 1)[0])
        if path in files:
            return 2
        return int(path.parent in directories)

    db.create_function("proximity", 1, proximity)
    rows = db.execute(
        """
        WITH history AS (
          SELECT run_id, subject, status, finished_at, uncovered_areas
          FROM runs WHERE project=? AND run_id<>? AND stale=0
            AND status IN ('complete','partial')
        ), discovery AS (
          SELECT run_id, defect_id, max(discovery_wave='gap') AS gap_hit,
            max(discovery_wave='initial') AS initial_hit
          FROM history JOIN candidates USING(run_id) JOIN passes USING(run_id,pass_id)
          GROUP BY run_id, defect_id
        ), examples AS (
          SELECT h.*, 'miss' AS kind, m.category, m.defect_id AS source,
            m.stage AS scenario, m.evidence AS evidence, 1 AS priority
          FROM history h JOIN comparisons USING(run_id)
            JOIN misses m USING(run_id,later_review_id)
          WHERE h.status='complete' AND comparable=1
          UNION ALL
          SELECT h.*, CASE WHEN gap_hit=1 AND initial_hit=0 THEN 'late' ELSE 'finding' END,
            f.category, f.defect_id, f.trigger, f.impact,
            CASE WHEN decision='confirmed' THEN 2 ELSE 3 END
          FROM history h JOIN findings f USING(run_id)
            LEFT JOIN discovery USING(run_id,defect_id)
            LEFT JOIN feedback USING(run_id,defect_id)
          WHERE h.status='complete' AND f.scope_status='in_scope' AND f.reported=1
            AND (f.pre_existing=0 OR decision='confirmed')
            AND coalesce(decision,verdict)='confirmed'
          UNION ALL
          SELECT h.*, 'gap', area.value, area.value, area.value, NULL, 4
          FROM history h, json_each(h.uncovered_areas) AS area
          WHERE area.type='text'
        ), relevant AS (
          SELECT e.*, coalesce((SELECT max(proximity(location)) FROM candidates c
            WHERE c.run_id=e.run_id AND c.defect_id=e.source AND e.kind<>'gap'),0) AS relevance
          FROM examples e
        ), ranked AS (
          SELECT *, row_number() OVER (
            PARTITION BY kind, category
            ORDER BY relevance DESC, priority, finished_at DESC, run_id, source
          ) AS example_number FROM relevant
        ), counts AS (
          SELECT kind, category, count(DISTINCT subject) AS subjects
          FROM examples GROUP BY kind, category
        )
        SELECT kind, category, subjects, run_id, subject, source,
          CASE relevance WHEN 2 THEN 'file' WHEN 1 THEN 'directory' ELSE 'project' END AS match,
          substr(scenario,1,160) AS scenario, substr(evidence,1,160) AS evidence
        FROM ranked JOIN counts USING(kind,category)
        WHERE example_number=1
        ORDER BY relevance DESC, priority, subjects DESC, finished_at DESC, category
        """,
        (project, exclude_run),
    )
    # Keep one kind of evidence from crowding out the others.
    remaining = {"miss": 2, "late": 2, "finding": 3, "gap": 2}
    selected = []
    for row in rows:
        if remaining[row["kind"]]:
            selected.append(dict(row))
            remaining[row["kind"]] -= 1
    return selected
