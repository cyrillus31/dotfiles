import { isDeepStrictEqual } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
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

const all = (sql, ...args) => db.prepare(sql).all(...args)
const one = (sql, ...args) => db.prepare(sql).get(...args)
const run = (sql, ...args) => db.prepare(sql).run(...args)
const input = () => JSON.parse(readFileSync(0, 'utf8'))
const primary = ['passes', 'results', 'candidates', 'scenario_checks', 'checks', 'findings', 'verdict_resolutions', 'questions']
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
const limits = JSON.parse(readFileSync(new URL('budgets.json', import.meta.url), 'utf8'))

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

function start({ mode, series_round = 1, ...row }) {
  requireValue(Number.isSafeInteger(series_round) && series_round > 0, 'Expected a positive series_round')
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
  const loader = fileURLToPath(new URL('features.py', import.meta.url))
  const override = join(directory, 'var', 'features.yaml')
  const config = JSON.parse(execFileSync('python3', ['-B', loader, row.level, override, String(series_round)], { encoding: 'utf8' }))
  const hint = mode === 'blind' || !config.features.recurring_focus ? null : one(
    'SELECT category,subjects FROM recurring WHERE project=? AND subjects>=2 ORDER BY subjects DESC,category LIMIT 1',
    project,
  )
  const revision = createHash('sha256')
  const instructions = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8')
  const skill_version = instructions.split('\n---\n', 1)[0].match(/^  version: "(\d+\.\d+\.\d+)"$/m)?.[1]
  requireValue(skill_version, 'Expected metadata.version in SKILL.md')
  revision.update(instructions)
  for (const file of ['../references/review-record.md', 'review.mjs', 'schema.sql',
    'budgets.json', 'workflow.py', 'history.py', '../features.yaml', 'features.py', 'briefs.py'])
    revision.update(readFileSync(new URL(file, import.meta.url)))
  const run_id = randomUUID()
  const focus = hint?.category ?? null
  const focus_count = hint?.subjects ?? 0
  insert('runs', {
    ...row,
    schema: 'mr_review_v2',
    run_id,
    round,
    focus,
    focus_count,
    skill_version,
    features: JSON.stringify(config.features),
    worker_budget: JSON.stringify(config.budget),
    rules_revision: revision.digest('hex'),
    status: 'running',
    stale: null,
    finished_at: null,
  })
  if (mode !== undefined) insert('workflow', { run_id, mode })
  const info = { run_id, round, mode, skill_version, ...config }
  if (mode === 'blind') return info
  const notes = config.features.project_notes ? projectNotes(project) : {}
  return { ...info, ...notes, ...(mode ? {} : { focus, focus_count }) }
}

function checkAlternate(result, events) {
  if ('alternate_na' in result) {
    const reason = result.alternate_na
    requireValue(typeof reason === 'string' && reason.trim(), 'Cite the constraint that rules out another state')
    result.coverage = [result.coverage, 'No alternate state: ' + reason].filter(Boolean).join('\n')
    delete result.alternate_na
    return
  }
  const cases = events.filter(e => e.table === 'scenario_checks' && e.pass_id === result.pass_id)
  const first = one('SELECT scenario FROM scenario_plans WHERE run_id=? AND priority=0 AND case_input IS NOT NULL', id)
  const primary = first ? cases.find(e => e.scenario === first.scenario) : cases[0]
  requireValue(primary && cases.some(other => {
    if (primary.action !== other.action) return false
    const a = primary.initial_state ?? {}
    const b = other.initial_state ?? {}
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    return [...keys].filter(k => !isDeepStrictEqual(a[k], b[k])).length === 1
  }), 'Supply two cases with the same action and one changed initial field, or cite alternate_na')
}

function assessAssignment(row, events) {
  const pass = one(`SELECT p.original,p.role,s.spec FROM current_passes p
    JOIN assignment_specs s ON s.run_id=p.run_id AND s.pass_id=p.original
    WHERE p.run_id=? AND p.pass_id=?`, id, row.pass_id)
  if (!pass) return
  const { job } = JSON.parse(pass.spec)
  const proof = row.check_evidence ?? {}
  requireValue(typeof proof === 'object' && !Array.isArray(proof) &&
    Object.entries(proof).every(([key, value]) => job.required_checks?.includes(key) &&
      typeof value === 'string' && value.trim()), 'Supply evidence for assigned checks only')
  if (row.check_evidence != null) row.check_evidence = JSON.stringify(proof)
  if (row.status !== 'complete') return
  const missing = (job.required_checks ?? []).filter(key => !Object.hasOwn(proof, key))
  if (!row.coverage?.trim()) missing.push('assignment coverage with evidence')
  if (!row.worker_id?.trim()) missing.push('worker identity')
  const supplied = events.filter(event => event.pass_id === row.pass_id)
  const claims = job.defect_id ? [job.defect_id] : pass.role === 'verifier'
    ? all(`SELECT DISTINCT defect_id FROM candidates JOIN passes USING(run_id,pass_id)
      WHERE run_id=? AND role='finder'`, id).map(c => c.defect_id) : []
  for (const claim of claims) {
    if (!supplied.some(e => e.table === 'checks' && e.defect_id === claim) &&
        !one('SELECT 1 FROM checks WHERE run_id=? AND pass_id=? AND defect_id=?', id, row.pass_id, claim))
      missing.push('claim ' + claim)
  }
  const scenarios = job.scenario_cases?.map(item => item.scenario) ?? job.required_scenarios ?? []
  for (const scenario of scenarios) {
    if (!supplied.some(e => e.table === 'scenario_checks' && e.scenario === scenario && e.status !== 'blocked'))
      missing.push('scenario ' + scenario)
  }
  if (row.gaps || missing.length) {
    row.status = 'partial'
    row.gaps = [row.gaps, ...missing].filter(Boolean).join(', ')
  }
}

function record(review, events) {
  const legacy = review.schema === 'mr_review_v1'
  const workflow = one('SELECT * FROM workflow WHERE run_id=?', id)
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
    if (workflow && table === 'passes')
      requireValue(row.role === 'coordinator', 'Reserve workers through workflow.py')
    if (workflow && table === 'findings')
      requireValue(workflow.phase === 'decide', 'Finish scheduled verification first')
    if (table === 'results' && workflow && review.features?.assignment_recovery)
      assessAssignment(row, events)
    if (table === 'results' && workflow?.phase === 'initial' && review.level === 'high' &&
        review.features?.alternate_states && review.features.scenario_coverage &&
        row.status === 'complete' && one("SELECT 1 FROM current_passes WHERE run_id=? AND pass_id=? AND original='initial-1'", id, row.pass_id)) checkAlternate(row, events)
    if (table === 'scenario_checks') {
      requireValue(review.features?.scenario_coverage && workflow &&
        ['initial', 'gap'].includes(workflow.phase), 'Scenario coverage unavailable')
      const finder = one(`SELECT p.discovery_wave FROM passes p JOIN results r USING(run_id,pass_id)
        WHERE p.run_id=? AND p.pass_id=? AND p.role='finder' AND r.status IN ('complete','partial')`, id, row.pass_id)
      requireValue(finder?.discovery_wave === workflow.phase, 'Need evidence from a current finder')
      for (const key of ['scenario', 'action', 'evidence'])
        requireValue(typeof row[key] === 'string' && row[key].trim(), 'Missing scenario field: ' + key)
      requireValue(row.scenario === row.scenario.trim(), 'Trim scenario names')
      const paired = review.features.revision_comparison && !review.local_diff_hash &&
        [review.base_sha, review.head_sha].every((sha) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha))
      const plan = one('SELECT case_input FROM scenario_plans WHERE run_id=? AND scenario=?', id, row.scenario)
      if (workflow.phase === 'gap' && review.level === 'high' && review.features.alternate_states) {
        const blocked = one(`SELECT initial_state,action FROM scenario_checks
          JOIN current_passes USING(run_id,pass_id) WHERE run_id=? AND original='initial-1' AND scenario=? AND status='blocked'`, id, row.scenario)
        if (blocked) requireValue(row.action === blocked.action && isDeepStrictEqual(row.initial_state, JSON.parse(blocked.initial_state)),
          'Recheck the blocked initial state and action')
      }
      const planned = plan?.case_input && JSON.parse(plan.case_input)
      if ((planned?.goal && row.status !== 'blocked') ||
          (review.features.outcome_contract && row.basis !== undefined)) {
        requireValue(typeof row.basis === 'string' && row.basis.trim(), 'Supply the basis for the expected outcome')
        row.evidence = 'Basis — ' + row.basis.trim() + '\n' + row.evidence
        delete row.basis
      }
      if (planned) {
        requireValue(row.action === planned.action && isDeepStrictEqual(row.initial_state, planned.initial_state),
          'Scenario input must match the planned initial state and action')
      }
      if (paired) {
        if (row.status !== 'blocked' || row.base_actual != null) {
          requireValue(typeof row.base_evidence === 'string' && row.base_evidence.trim(),
            'Supply base_evidence for the base result')
        }
      } else {
        requireValue(row.base_actual == null && row.base_evidence == null, 'Revision comparison unavailable')
      }
      const stateKeys = ['initial_state', 'expected', 'actual', ...(paired ? ['base_actual'] : [])]
      for (const key of stateKeys) {
        if (['actual', 'base_actual'].includes(key) && row.status === 'blocked' && row[key] == null) continue
        const value = row[key]
        requireValue(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length,
          'Supply a nonempty scenario object: ' + key)
        if (paired && ['actual', 'base_actual'].includes(key)) {
          requireValue(isDeepStrictEqual(Object.keys(JSON.parse(row.expected)).sort(), Object.keys(value).sort()),
            'Use the same observation fields for expected, base and head results')
        }
        row[key] = JSON.stringify(value)
      }
      if (row.status !== 'blocked')
        requireValue((row.status === 'passed') === isDeepStrictEqual(JSON.parse(row.expected), JSON.parse(row.actual)),
          'Scenario status must match the expected and actual values')
      if (row.status === 'failed')
        requireValue(row.defect_id && one('SELECT 1 FROM candidates WHERE run_id=? AND pass_id=? AND defect_id=?',
          id, row.pass_id, row.defect_id), 'A failed scenario needs a matching finder claim')
    }
    if (table === 'checks') {
      requireValue(!one('SELECT 1 FROM verdict_resolutions WHERE run_id=? AND defect_id=?', id, row.defect_id),
        'Record all checks before resolving a verifier conflict')
      if (workflow) {
        const target = one('SELECT defect_id FROM dedicated_checks WHERE run_id=? AND pass_id=?', id, row.pass_id)
        requireValue(!target || target.defect_id === row.defect_id, 'Dedicated verifier received another claim')
      }
    }
    if (table === 'verdict_resolutions') {
      requireValue(review.features?.verdict_resolutions !== false, 'Verdict resolutions disabled')
      requireValue(typeof row.reason === 'string' && row.reason.trim() &&
        typeof row.evidence === 'string' && row.evidence.trim(), 'Supply a resolution reason and evidence')
      requireValue(one(`SELECT 1 FROM verifier_conflicts JOIN findings USING(run_id,defect_id)
        WHERE run_id=? AND defect_id=? AND verdict IN ('confirmed','rejected') AND verdict=?`,
        id, row.defect_id, row.verdict), 'Resolution must match the final finding for a verifier conflict')
    }
    if (table === 'findings' && (!legacy || row.scope_status != null))
      requireValue(
        ['in_scope', 'out_of_scope', 'needs_decision'].includes(row.scope_status),
        'Set scope_status for each finding',
      )
    if (table === 'findings' && row.scope_status === 'out_of_scope' && row.reported)
      requireValue(review.features?.out_of_scope_suggestions !== false, 'Out-of-scope suggestions disabled')
    if (table === 'passes' && row.discovery_wave != null)
      requireValue(row.role === 'finder' && ['initial', 'gap'].includes(row.discovery_wave),
        'Only finders have an initial or gap discovery wave')
    if (table === 'passes' && row.context_mode != null) {
      requireValue(['elephant', 'goldfish'].includes(row.context_mode), 'Invalid context_mode')
      if (row.role === 'finder' && row.context_mode === 'goldfish')
        requireValue(!row.prior_findings_seen && !row.focus_applied, 'Goldfish finders need fresh context')
    }
    if (table === 'passes' && row.focus_applied)
      requireValue(
        review.focus &&
          ((row.role === 'coordinator' && row.context_mode === 'elephant') ||
            (legacy && row.role === 'finder' && row.context_mode == null)) &&
          !one('SELECT 1 FROM passes WHERE run_id=? AND focus_applied=1', id),
        'Only the Elephant coordinator can use a history hint once per round',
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
      const dedicated = one(`SELECT 1 FROM dedicated_checks d WHERE run_id=? AND defect_id=?
        AND NOT EXISTS (SELECT 1 FROM checks k JOIN results r USING(run_id,pass_id)
          WHERE k.run_id=d.run_id AND k.pass_id=d.pass_id AND k.defect_id=d.defect_id
          AND k.verdict='confirmed' AND r.status='complete')`, id, row.defect_id)
      requireValue(!dedicated, 'Dedicated check has not confirmed the claim')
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

function scenarioGaps() {
  return all(`SELECT scenario FROM scenario_coverage WHERE run_id=? AND checked=0
    ORDER BY priority IS NULL,priority,scenario`, id).map(row => row.scenario)
}

function finish(review, row) {
  requireValue(review.status === 'running', 'Review already frozen')
  requireValue(['complete', 'partial', 'failed'].includes(row.status), 'Invalid final status')
  const budget = review.worker_budget ?? limits[review.level]
  const finders = budget.finders.length
  const verifiers = budget.verifiers.length
  const maximum = budget.turns
  const workflow = one('SELECT * FROM workflow WHERE run_id=?', id)
  const counts = one(
    `SELECT count(DISTINCT worker_id) FILTER(WHERE role='finder' AND status='complete'
      AND discovery_wave IS NOT 'gap') AS finders,
    count(*) FILTER(WHERE discovery_wave='gap') AS gap_finders,
    count(DISTINCT worker_id) FILTER(WHERE role='verifier' AND status='complete') AS verifiers,
    count(DISTINCT worker_id) FILTER(WHERE role IN ('finder','verifier') AND status='complete') AS reviewers,
    count(*) FILTER(WHERE role<>'coordinator') AS turns,
    count(*) FILTER(WHERE status IS NULL OR status<>'complete') AS incomplete,
    count(*) FILTER(WHERE context_mode IS NOT
      CASE WHEN role='coordinator' THEN 'elephant' ELSE 'goldfish' END) AS unverified_context
    FROM current_passes LEFT JOIN results USING(run_id,pass_id) WHERE run_id=?`,
    id,
  )
  const unreviewed = one(
    `SELECT 1 FROM candidates LEFT JOIN findings USING(run_id,defect_id)
    WHERE run_id=? AND (verdict IS NULL OR scope_status='needs_decision'
      OR (verdict='unknown' AND scope_status IS NOT 'out_of_scope'))`,
    id,
  )
  const blocked = one(
    `SELECT 1 FROM questions LEFT JOIN resolutions USING(run_id,question_id)
    WHERE run_id=? AND blocking=1 AND answer IS NULL`,
    id,
  )
  if (row.uncovered_areas != null) {
    const areas = row.uncovered_areas
    requireValue(Array.isArray(areas) && areas.every((a) => typeof a === 'string' && a.trim()),
      'Supply an array of uncovered areas')
    requireValue(!areas.length || row.status !== 'complete', 'Uncovered areas require partial or failed status')
    row.uncovered_areas = JSON.stringify([...new Set(areas)])
  }
  if (row.status === 'complete') {
    const conflict = review.features?.verdict_resolutions !== false && one(`SELECT defect_id FROM verifier_conflicts
      LEFT JOIN verdict_resolutions USING(run_id,defect_id)
      WHERE run_id=? AND verdict IS NULL LIMIT 1`, id)
    requireValue(!conflict, `Unresolved verifier conflict for ${conflict?.defect_id}. Record a resolution or finish partial.`)
    if (workflow) {
      requireValue(workflow.phase === 'decide' && row.uncovered_areas === '[]',
        'Finish scheduled verification and report uncovered areas first')
      if (review.features?.scenario_coverage) {
        const gaps = scenarioGaps()
        requireValue(!gaps.length, 'Uncovered scenarios require evidence or partial status: ' + gaps.join(', '))
        if (review.features.recheck_success) {
          const missing = one(`SELECT p.assignment FROM current_passes p
            JOIN scenario_plans s ON s.run_id=p.run_id AND s.scenario=p.assignment
            WHERE p.run_id=? AND p.discovery_wave='gap' AND json_extract(s.case_input,'$.goal') IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM scenario_checks c WHERE c.run_id=p.run_id
                AND c.pass_id=p.pass_id AND c.scenario=s.scenario AND c.status<>'blocked') LIMIT 1`, id)
          requireValue(!missing, 'Missing independent scenario check: ' + missing?.assignment)
        }
      }
      if (review.features?.independent_verification === false) {
        const missing = one(`SELECT 1 FROM candidates c WHERE c.run_id=? AND NOT EXISTS (
          SELECT 1 FROM checks k JOIN passes p USING(run_id,pass_id)
          WHERE k.run_id=c.run_id AND k.defect_id=c.defect_id AND p.role='coordinator') LIMIT 1`, id)
        requireValue(!missing, 'Coordinator must check each claim when separate verification is off')
      }
      const unchecked = one(
        `SELECT 1 FROM candidates c JOIN passes f USING(run_id,pass_id)
         JOIN current_passes v ON v.run_id=c.run_id AND v.role='verifier'
         WHERE c.run_id=? AND f.role='finder' AND NOT EXISTS (
           SELECT 1 FROM checks k WHERE k.run_id=c.run_id AND k.defect_id=c.defect_id
             AND k.pass_id=v.pass_id) LIMIT 1`, id)
      requireValue(!unchecked, 'Each verifier must check every distinct finder claim')
      requireValue(!one(`SELECT 1 FROM dedicated_checks d LEFT JOIN checks k USING(run_id,pass_id,defect_id)
        WHERE d.run_id=? AND k.verdict IS NULL`, id), 'Missing dedicated check')
    }
    requireValue(row.stale === false || row.stale === 0, 'Check freshness first')
    requireValue(
      row.coverage && !row.gaps && (review.head_sha || review.local_diff_hash),
      'Need scope evidence and no gaps',
    )
    requireValue(
      counts.finders >= finders &&
        (review.schema === 'mr_review_v1' || !counts.unverified_context) &&
        counts.verifiers >= verifiers &&
        counts.reviewers >= finders + verifiers + counts.gap_finders &&
        !counts.incomplete &&
        counts.turns <= maximum &&
        !unreviewed &&
        !blocked,
      'Incomplete passes, budget overrun, unresolved claim or blocking decision',
    )
  } else requireValue(row.gaps, 'Describe the gap')
  const allowed = ['status', 'stale', 'coverage', 'gaps', 'uncovered_areas', 'merged_tree', 'tested_sha', 'pipeline_id']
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
    recovery: query(`SELECT a.run_id,a.original,count(*) AS retries,
      max(CASE WHEN p.pass_id IS NOT NULL AND r.status='complete' THEN 1 ELSE 0 END) AS recovered,
      count(r.tool_calls) AS measured_attempts,sum(r.tool_calls) AS tool_calls,
      sum(r.duration_seconds) AS duration_seconds,sum(r.cost_usd) AS cost_usd
      FROM recoveries a JOIN runs USING(run_id) LEFT JOIN results r USING(run_id,pass_id)
      LEFT JOIN current_passes p USING(run_id,pass_id)
      WHERE project=? GROUP BY a.run_id,a.original`),
    scenario_coverage: query(`SELECT r.run_id,
      count(c.priority) AS planned,
      count(c.priority) FILTER(WHERE c.checked=1) AS checked,
      count(c.priority) FILTER(WHERE EXISTS (SELECT 1 FROM scenario_checks s
        WHERE s.run_id=c.run_id AND s.scenario=c.scenario AND s.base_actual IS NOT NULL
        AND s.status IN ('passed','failed'))) AS paired_checked,
      count(c.scenario) FILTER(WHERE c.priority IS NULL) AS additional,
      count(c.scenario) FILTER(WHERE c.checked=0) AS gaps
      FROM runs r JOIN workflow USING(run_id) LEFT JOIN scenario_coverage c USING(run_id)
      WHERE r.project=? AND json_extract(r.features,'$.scenario_coverage')=1 GROUP BY r.run_id`),
    learning: query(`SELECT r.run_id,r.subject,r.round,w.mode,w.phase,
      json_array_length(w.considered) AS considered,json_array_length(w.applied) AS applied
      FROM workflow w JOIN runs r USING(run_id) WHERE r.project=? ORDER BY r.started_at,r.round`),
    runs: query(
      'SELECT level,status,stale,count(*) AS rounds FROM runs WHERE project=? GROUP BY level,status,stale',
    ),
    rounds: query(`SELECT run_id,subject,round,skill_version,rules_revision,features,level,status,stale,started_at,focus,focus_count,
      (SELECT count(*) FROM candidates c WHERE c.run_id=r.run_id) AS candidates,
      (SELECT count(DISTINCT defect_id) FROM candidates c WHERE c.run_id=r.run_id) AS unique_claims,
      (SELECT count(*) FROM findings f WHERE f.run_id=r.run_id AND verdict='confirmed'
        AND (scope_status='in_scope' OR (scope_status IS NULL AND pre_existing=0))) AS confirmed,
      (SELECT count(*) FROM findings f WHERE f.run_id=r.run_id AND reported=1
        AND (scope_status='in_scope' OR scope_status IS NULL)) AS reported,
      (SELECT CASE WHEN count(*)=count(scope_status) THEN count(*) FILTER(WHERE scope_status='out_of_scope' AND reported=1) END
        FROM findings f WHERE f.run_id=r.run_id) AS out_of_scope,
      (SELECT count(*) FROM passes p WHERE p.run_id=r.run_id AND focus_applied=1) AS focus_used
      FROM runs r WHERE project=? ORDER BY started_at,subject,round`)
      .map((row) => ({ ...row, features: JSON.parse(row.features) })),
    discovery: query(`WITH found AS (
      SELECT f.run_id,f.defect_id,
        max(p.discovery_wave='initial') AS initial_hit, max(p.discovery_wave='gap') AS gap_hit
      FROM findings f JOIN candidates USING(run_id,defect_id) JOIN passes p USING(run_id,pass_id)
      LEFT JOIN feedback USING(run_id,defect_id)
      WHERE f.scope_status='in_scope' AND f.reported=1 AND f.verdict='confirmed'
        AND coalesce(decision,'confirmed')='confirmed'
      GROUP BY f.run_id,f.defect_id
    ), missed AS (
      SELECT run_id,count(DISTINCT defect_id) AS n FROM comparisons
      LEFT JOIN misses USING(run_id,later_review_id) WHERE comparable=1 GROUP BY run_id
    )
    SELECT r.run_id,r.subject,r.round,r.status,r.uncovered_areas,
      count(f.defect_id) AS valid_reported,
      count(*) FILTER(WHERE f.initial_hit=1) AS initial_yield,
      count(*) FILTER(WHERE f.gap_hit=1 AND f.initial_hit=0) AS gap_yield,
      m.n AS known_misses,
      CASE WHEN r.status='complete' AND r.stale=0
        THEN 1.0*count(f.defect_id)/nullif(count(f.defect_id)+m.n,0) END AS known_recall
    FROM runs r LEFT JOIN found f USING(run_id) LEFT JOIN missed m USING(run_id)
    WHERE r.project=? AND r.uncovered_areas IS NOT NULL GROUP BY r.run_id ORDER BY r.started_at,r.round`)
      .map((r) => ({ ...r, uncovered_areas: JSON.parse(r.uncovered_areas) })),
    recurring: query(
      'SELECT category,subjects FROM recurring WHERE project=? ORDER BY subjects DESC,category',
    ),
    findings:
      query(`SELECT status,stale,category,severity,verdict,scope_status,pre_existing,reported,decision AS human_decision,count(*) AS defects
      FROM findings JOIN runs USING(run_id) LEFT JOIN feedback USING(run_id,defect_id)
      WHERE project=? GROUP BY status,stale,category,severity,verdict,scope_status,pre_existing,reported,decision`),
    questions: query(`SELECT kind,category,blocking,count(*) AS raised,count(*)-count(answer) AS open
      FROM questions JOIN runs USING(run_id) LEFT JOIN resolutions USING(run_id,question_id)
      WHERE project=? GROUP BY kind,category,blocking`),
    passes: query(`SELECT level,role,context_mode,requested_model,provider,actual_model,model_version,
      actual_effort,results.status,count(*) AS turns,
      count(total_input_tokens) AS measured_inputs,avg(total_input_tokens) AS mean_input_tokens,
      avg(instruction_tokens) AS mean_instruction_tokens,avg(brief_tokens) AS mean_brief_tokens,
      avg(brief_bytes) AS mean_brief_bytes,
      avg(peak_input_tokens) AS mean_peak_tokens,avg(output_tokens) AS mean_output_tokens,
      avg(duration_seconds) AS mean_seconds,avg(cost_usd) AS mean_cost_usd
      FROM passes JOIN runs USING(run_id) LEFT JOIN results USING(run_id,pass_id)
      LEFT JOIN brief_metrics USING(run_id,pass_id)
      WHERE project=? GROUP BY level,role,context_mode,requested_model,provider,actual_model,model_version,
      actual_effort,results.status`),
    worker_models: query(`SELECT p.run_id,role,requested_model,requested_effort,provider,
      actual_model,model_version,actual_effort,results.status,count(*) AS turns
      FROM passes p JOIN runs USING(run_id) LEFT JOIN results USING(run_id,pass_id)
      WHERE project=? AND role<>'coordinator'
      GROUP BY p.run_id,role,requested_model,requested_effort,provider,actual_model,model_version,
      actual_effort,results.status ORDER BY p.run_id,role,requested_model,model_version`),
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
  review.features = JSON.parse(review.features)
  review.worker_budget = JSON.parse(review.worker_budget)
  if (command === 'notes') {
    const workflow = one('SELECT mode FROM workflow WHERE run_id=?', id)
    requireValue(workflow?.mode === 'standard' && review.features?.project_notes, 'Notes unavailable')
    const { label } = input()
    const notes = projectNotes(review.project).notes ?? {}
    requireValue(typeof label === 'string' && Object.hasOwn(notes, label), 'Unknown note label')
    return { label, path: notes[label] }
  }
  if (command === 'record') return record(review, input())
  if (command === 'finish') return finish(review, input())
  requireValue(command === 'export', 'Unknown command')
  const output = { ...review }
  output.brief_metrics = all('SELECT * FROM brief_metrics WHERE run_id=? ORDER BY pass_id', id)
  const workflow = one('SELECT * FROM workflow WHERE run_id=?', id)
  if (workflow) {
    for (const key of ['models', 'considered', 'applied']) workflow[key] = JSON.parse(workflow[key])
    output.workflow = workflow
    workflow.recoveries = all('SELECT * FROM recoveries WHERE run_id=? ORDER BY original,attempt', id)
    workflow.required_checks = all("SELECT pass_id,json_extract(spec,'$.job.required_checks') AS names FROM assignment_specs WHERE run_id=?", id)
      .filter(row => row.names).map(row => ({ pass_id: row.pass_id, names: JSON.parse(row.names) }))
    workflow.paths = all('SELECT path FROM review_paths WHERE run_id=? ORDER BY path', id).map((row) => row.path)
    workflow.dedicated_checks = all('SELECT pass_id,defect_id FROM dedicated_checks WHERE run_id=?', id)
  }
  if (output.uncovered_areas != null) output.uncovered_areas = JSON.parse(output.uncovered_areas)
  for (const table of [...primary, ...later])
    output[table] = all('SELECT * FROM ' + table + ' WHERE run_id=?', id)
  if (review.features?.scenario_coverage) {
    output.scenario_gaps = scenarioGaps()
    const plan = all('SELECT scenario,case_input FROM scenario_plans WHERE run_id=? ORDER BY priority', id)
    output.scenarios = plan.map(row => row.scenario)
    output.scenario_cases = plan.filter(({ case_input }) => case_input != null)
      .map(({ scenario, case_input }) => ({ scenario, ...JSON.parse(case_input) }))
    for (const item of output.scenario_checks)
      for (const key of ['initial_state', 'expected', 'actual', 'base_actual']) item[key] = JSON.parse(item[key])
  }
  for (const r of output.results) {
    r.input_tokens_by_call = JSON.parse(r.input_tokens_by_call)
    if (r.check_evidence) r.check_evidence = JSON.parse(r.check_evidence)
  }
  return output
}

db.exec('BEGIN IMMEDIATE')
try {
  // Preserve legacy verdicts without guessing whether the user authorized a fix.
  for (const [table, field] of [
    ['results', 'check_evidence'], ['findings', 'scope_status'], ['passes', 'context_mode'],
    ['runs', 'skill_version'], ['runs', 'uncovered_areas'], ['passes', 'discovery_wave'],
    ['runs', 'features'], ['runs', 'worker_budget'], ['brief_metrics', 'applied_signals'],
    ['scenario_plans', 'case_input'], ['scenario_checks', 'base_actual'], ['scenario_checks', 'base_evidence'],
  ]) {
    const columns = all('PRAGMA table_info(' + table + ')')
    if (columns.length && !columns.some((column) => column.name === field)) {
      db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + field + ' TEXT')
      if (table === 'findings') db.exec('DROP VIEW IF EXISTS recurring')
    }
  }
  db.exec(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'))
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
