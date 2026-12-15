import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const [command, id] = process.argv.slice(2)
const data = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
const directory = join(data, 'multi-agent-review')
process.umask(0o077)
mkdirSync(directory, { recursive: true, mode: 0o700 })
const db = new DatabaseSync(join(directory, 'reviews.sqlite3'))
db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
db.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'))

const all = (sql, ...args) => db.prepare(sql).all(...args)
const one = (sql, ...args) => db.prepare(sql).get(...args)
const run = (sql, ...args) => db.prepare(sql).run(...args)
const input = () => JSON.parse(readFileSync(0, 'utf8'))
const primary = ['passes', 'results', 'candidates', 'checks', 'findings', 'questions']
const later = ['resolutions', 'feedback', 'comparisons', 'misses']
const categories = [
  'contract',
  'validation',
  'state',
  'retry',
  'concurrency',
  'data_loss',
  'compatibility',
  'performance',
  'configuration',
  'user_flow',
  'observability',
  'other',
]
const limits = { low: [1, 1, 2], medium: [2, 1, 4], high: [4, 2, 8] }

function requireValue(condition, message) {
  if (!condition) throw new Error(message)
}

function fields(table, row) {
  const columns = all('PRAGMA table_info(' + table + ')').map((c) => c.name)
  for (const [key, value] of Object.entries(row)) {
    requireValue(columns.includes(key), 'Unknown column: ' + key)
    requireValue(
      value === null ||
        (typeof value === 'string' && value.trim()) ||
        typeof value === 'boolean' ||
        (Number.isFinite(value) && value >= 0),
      'Invalid value: ' + key,
    )
  }
  return Object.keys(row)
}

function insert(table, row) {
  const keys = fields(table, row)
  const values = Object.values(row).map((v) => (typeof v === 'boolean' ? Number(v) : v))
  run(
    'INSERT INTO ' + table + ' (' + keys.join(',') + ') VALUES (' + keys.map(() => '?').join(',') + ')',
    ...values,
  )
}

function projectNotes(project) {
  const file = join(directory, 'var', 'projects.json')
  try {
    const groups = JSON.parse(readFileSync(file, 'utf8'))
    const matches = groups.filter(
      (group) => Array.isArray(group.projects) && group.projects.includes(project),
    )
    if (!matches.length) return {}
    const notes = matches[0].notes
    if (
      matches.length !== 1 ||
      !notes ||
      typeof notes !== 'object' ||
      Array.isArray(notes) ||
      !Object.values(notes).every((path) => typeof path === 'string' && path.startsWith('/'))
    ) {
      return { notes_warning: 'Invalid or duplicate project mapping. Review without notes.' }
    }
    return { notes }
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    return { notes_warning: 'Cannot read var/projects.json. Review without notes.' }
  }
}

function start(row) {
  const { project, subject } = row
  const supplied = [
    'project',
    'subject',
    'level',
    'scope',
    'issue_key',
    'mr_iid',
    'diff_version_id',
    'base_sha',
    'head_sha',
    'target_sha',
    'merged_tree',
    'tested_sha',
    'pipeline_id',
    'local_diff_hash',
    'files_changed',
    'additions',
    'deletions',
    'prior_findings_seen',
  ]
  requireValue(
    Object.keys(row).every((k) => supplied.includes(k)),
    'Unexpected start field',
  )
  requireValue(project && subject && row.scope && row.level, 'Need project, subject, scope and level')
  const { round } = one(
    'SELECT coalesce(max(round),0)+1 AS round FROM runs WHERE project=? AND subject=?',
    project,
    subject,
  )
  const hint = one(
    'SELECT category,subjects FROM recurring WHERE project=? AND subjects>=2 ORDER BY subjects DESC,category LIMIT 1',
    project,
  )
  const revision = createHash('sha256')
  for (const file of ['../SKILL.md', '../references/review-record.md', 'review.mjs', 'schema.sql'])
    revision.update(readFileSync(new URL(file, import.meta.url)))
  const run_id = randomUUID()
  const focus = hint?.category ?? null
  const focus_count = hint?.subjects ?? 0
  insert('runs', {
    ...row,
    run_id,
    round,
    focus,
    focus_count,
    rules_revision: revision.digest('hex'),
    status: 'running',
    stale: null,
    finished_at: null,
  })
  return { run_id, round, focus, focus_count, ...projectNotes(project) }
}

function record(review, events) {
  requireValue(Array.isArray(events) && events.length, 'Supply a nonempty JSON array')
  for (const { table, ...row } of events) {
    requireValue(
      !['run_id', 'started_at', 'recorded_at', 'opened_at', 'resolved_at'].some((k) => k in row),
      'The recorder supplies the run ID and timestamps',
    )
    requireValue(
      later.includes(table) || (review.status === 'running' && primary.includes(table)),
      'Unknown table or frozen review: ' + table,
    )
    if (table === 'feedback' || table === 'comparisons' || table === 'misses')
      requireValue(review.status !== 'running', 'Finish the independent review first')
    if (row.category !== undefined) requireValue(categories.includes(row.category), 'Unknown category')
    if (table === 'passes' && row.focus_applied)
      requireValue(
        review.focus &&
          row.role === 'finder' &&
          !one('SELECT 1 FROM passes WHERE run_id=? AND focus_applied=1', id),
        'Only one finder can use an eligible history hint',
      )
    if (table === 'candidates')
      requireValue(
        !one('SELECT 1 FROM findings WHERE run_id=? AND defect_id=?', id, row.defect_id),
        'Log all candidates before deciding the defect',
      )
    if (table === 'results' && row.input_tokens_by_call != null) {
      const calls = row.input_tokens_by_call
      requireValue(
        Array.isArray(calls) && calls.length && calls.every((n) => Number.isSafeInteger(n) && n >= 0),
        'Expected nonnegative token counts for all calls',
      )
      row.peak_input_tokens = Math.max(...calls)
      row.total_input_tokens = calls.reduce((a, b) => a + b, 0)
      row.input_tokens_by_call = JSON.stringify(calls)
    }
    if (['checks', 'findings', 'questions'].includes(table) && row.defect_id != null)
      requireValue(
        one('SELECT 1 FROM candidates WHERE run_id=? AND defect_id=?', id, row.defect_id),
        'Unknown defect',
      )
    if (table === 'findings' && row.verdict === 'confirmed') {
      const proof = one(
        `SELECT 1 FROM checks c JOIN results r USING(run_id,pass_id)
        WHERE c.run_id=? AND c.defect_id=? AND c.verdict='confirmed' AND r.status='complete'
        AND r.worker_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM candidates a LEFT JOIN results b USING(run_id,pass_id)
          WHERE a.run_id=c.run_id AND a.defect_id=c.defect_id
          AND (a.pass_id=c.pass_id OR b.worker_id IS NULL OR b.worker_id=r.worker_id))`,
        id,
        row.defect_id,
      )
      requireValue(proof, 'Need a separate completed check before confirmation')
    }
    insert(table, { ...row, run_id: id })
  }
  const invalid = one(
    `SELECT 1 FROM comparisons c WHERE run_id=? AND coalesce(miss_count,0) <>
    (SELECT count(*) FROM misses m WHERE m.run_id=c.run_id AND m.later_review_id=c.later_review_id)`,
    id,
  )
  requireValue(!invalid, 'Record comparison and all its misses together')
  return { run_id: id, recorded: events.length }
}

function finish(review, row) {
  requireValue(review.status === 'running', 'Review already frozen')
  requireValue(['complete', 'partial', 'failed'].includes(row.status), 'Invalid final status')
  const [finders, verifiers, maximum] = limits[review.level]
  const counts = one(
    `SELECT count(*) FILTER(WHERE role='finder' AND status='complete') AS finders,
    count(*) FILTER(WHERE role='verifier' AND status='complete') AS verifiers,
    count(*) FILTER(WHERE role<>'coordinator') AS turns,
    count(*) FILTER(WHERE status IS NULL OR status<>'complete') AS incomplete
    FROM passes LEFT JOIN results USING(run_id,pass_id) WHERE run_id=?`,
    id,
  )
  const unreviewed = one(
    `SELECT 1 FROM candidates LEFT JOIN findings USING(run_id,defect_id)
    WHERE run_id=? AND (verdict IS NULL OR verdict='unknown')`,
    id,
  )
  const blocked = one(
    `SELECT 1 FROM questions LEFT JOIN resolutions USING(run_id,question_id)
    WHERE run_id=? AND blocking=1 AND answer IS NULL`,
    id,
  )
  if (row.status === 'complete') {
    requireValue(row.stale === false || row.stale === 0, 'Check freshness first')
    requireValue(
      row.coverage && !row.gaps && (review.head_sha || review.local_diff_hash),
      'Need scope evidence and no gaps',
    )
    requireValue(
      counts.finders >= finders &&
        counts.verifiers >= verifiers &&
        !counts.incomplete &&
        counts.turns <= maximum &&
        !unreviewed &&
        !blocked,
      'Incomplete passes, budget overrun, unresolved claim or blocking decision',
    )
  } else requireValue(row.gaps, 'Describe the gap')
  const allowed = ['status', 'stale', 'coverage', 'gaps', 'merged_tree', 'tested_sha', 'pipeline_id']
  const keys = fields('runs', row)
  requireValue(
    keys.every((k) => allowed.includes(k)),
    'Cannot change pinned review fields',
  )
  run(
    'UPDATE runs SET finished_at=CURRENT_TIMESTAMP,' +
      keys.map((k) => k + '=?').join(',') +
      ' WHERE run_id=?',
    ...Object.values(row).map((v) => (typeof v === 'boolean' ? Number(v) : v)),
    id,
  )
  return { run_id: id, status: row.status, ...counts }
}

function stats(project) {
  const query = (sql) => all(sql, project)
  return {
    runs: query(
      'SELECT level,status,stale,count(*) AS rounds FROM runs WHERE project=? GROUP BY level,status,stale',
    ),
    rounds: query(`SELECT run_id,subject,round,level,status,stale,started_at,focus,focus_count,
      (SELECT count(*) FROM candidates c WHERE c.run_id=r.run_id) AS candidates,
      (SELECT count(DISTINCT defect_id) FROM candidates c WHERE c.run_id=r.run_id) AS unique_claims,
      (SELECT count(*) FROM findings f WHERE f.run_id=r.run_id AND verdict='confirmed' AND pre_existing=0) AS confirmed,
      (SELECT count(*) FROM findings f WHERE f.run_id=r.run_id AND reported=1) AS reported,
      (SELECT count(*) FROM passes p WHERE p.run_id=r.run_id AND focus_applied=1) AS focus_used
      FROM runs r WHERE project=? ORDER BY started_at,subject,round`),
    recurring: query(
      'SELECT category,subjects FROM recurring WHERE project=? ORDER BY subjects DESC,category',
    ),
    findings:
      query(`SELECT status,stale,category,severity,verdict,pre_existing,reported,decision AS human_decision,count(*) AS defects
      FROM findings JOIN runs USING(run_id) LEFT JOIN feedback USING(run_id,defect_id)
      WHERE project=? GROUP BY status,stale,category,severity,verdict,pre_existing,reported,decision`),
    questions: query(`SELECT kind,category,blocking,count(*) AS raised,count(*)-count(answer) AS open
      FROM questions JOIN runs USING(run_id) LEFT JOIN resolutions USING(run_id,question_id)
      WHERE project=? GROUP BY kind,category,blocking`),
    passes: query(`SELECT level,role,actual_model,actual_effort,results.status,count(*) AS turns,
      count(total_input_tokens) AS measured_inputs,avg(total_input_tokens) AS mean_input_tokens,
      avg(peak_input_tokens) AS mean_peak_tokens,avg(output_tokens) AS mean_output_tokens,
      avg(duration_seconds) AS mean_seconds,avg(cost_usd) AS mean_cost_usd
      FROM passes JOIN runs USING(run_id) LEFT JOIN results USING(run_id,pass_id)
      WHERE project=? GROUP BY level,role,actual_model,actual_effort,results.status`),
    comparisons: query(`SELECT level,reviewer,model,count(*) AS compared,sum(miss_count>0) AS with_misses,
      sum(miss_count) AS misses,avg(miss_count>0) AS fraction_with_misses
      FROM comparisons JOIN runs USING(run_id) WHERE project=? AND comparable=1
      AND status='complete' AND stale=0 GROUP BY level,reviewer,model`),
    misses: query(`SELECT category,severity,stage,count(*) AS misses FROM misses JOIN runs USING(run_id)
      WHERE project=? AND status='complete' AND stale=0 GROUP BY category,severity,stage`),
  }
}

function execute() {
  if (command === 'start') return start(input())
  if (command === 'stats' && id) return stats(id)
  requireValue(id, 'Usage: review.mjs start | stats PROJECT | record|finish|export RUN_ID')
  const review = one('SELECT * FROM runs WHERE run_id=?', id)
  requireValue(review, 'Unknown run_id')
  if (command === 'record') return record(review, input())
  if (command === 'finish') return finish(review, input())
  requireValue(command === 'export', 'Unknown command')
  const output = { ...review }
  for (const table of [...primary, ...later])
    output[table] = all('SELECT * FROM ' + table + ' WHERE run_id=?', id)
  for (const r of output.results) r.input_tokens_by_call = JSON.parse(r.input_tokens_by_call)
  return output
}

db.exec('BEGIN IMMEDIATE')
try {
  const result = execute()
  db.exec('COMMIT')
  console.log(JSON.stringify(result))
} catch (error) {
  db.exec('ROLLBACK')
  console.error(error.message)
  process.exitCode = 1
} finally {
  db.close()
}
