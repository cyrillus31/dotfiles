import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'review-log-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  function call(command, id, payload) {
    if (command === 'plan') payload = { scenarios: [], ...payload }
    const schedule = ['plan', 'reflect', 'next'].includes(command)
    const script = fileURLToPath(new URL(schedule ? 'workflow.py' : 'review.mjs', import.meta.url))
    const executable = schedule ? 'python3' : process.execPath
    const result = spawnSync(executable, [...(schedule ? ['-B'] : []), script, command, ...(id ? [id] : [])], {
      env: { ...process.env, XDG_DATA_HOME: directory },
      encoding: 'utf8',
      input: JSON.stringify(payload),
    })
    if (result.status !== 0) throw Error(result.stderr)
    return JSON.parse(result.stdout)
  }
  const start = (subject, opts = {}) =>
    call('start', null, {
      project: 'checkout',
      scope: 'cart',
      subject,
      head_sha: 'abcdef',
      level: 'low',
      ...opts,
    })
  const record = (id, ...rows) => call('record', id, rows)
  const finish = (id, opts = {}) =>
    call('finish', id, { status: 'complete', stale: false, coverage: 'cart', ...opts })
  const stats = (project = 'checkout') => call('stats', project)
  return { call, start, record, finish, stats, dump: (id) => call('export', id), directory }
}

const pass = (pass_id, role) => ({
  table: 'passes',
  pass_id,
  role,
  context_mode: 'goldfish',
  harness: 'test',
  assignment: 'cart',
  requested_model: 'example',
})
const result = (pass_id, worker_id) => ({ table: 'results', pass_id, worker_id, coverage: 'cart:1 traced', status: 'complete' })
const noAlternate = (pass_id) => ({
  ...result(pass_id, pass_id),
  ...(pass_id === 'initial-1' ? { alternate_na: 'Fixture has no caller inputs' } : {}),
})
const turns = [pass('f', 'finder'), result('f', 'reader'), pass('v', 'verifier'), result('v', 'skeptic')]
const candidate = {
  table: 'candidates',
  candidate_id: 'c1',
  pass_id: 'f',
  defect_id: 'd1',
  location: 'cart.js:3',
  claim: 'zero ignored',
}
const check = {
  table: 'checks',
  pass_id: 'v',
  defect_id: 'd1',
  method: 'test',
  verdict: 'confirmed',
  evidence: 'paid 750',
}
const finding = {
  table: 'findings',
  defect_id: 'd1',
  scope_status: 'in_scope',
  category: 'validation',
  severity: 'major',
  trigger: 'zero cap',
  impact: 'undercharge',
  evidence: 'expected 1000, got 750',
  verdict: 'confirmed',
  reported: true,
  pre_existing: false,
}

test('Python scheduler reserves four finders, at most two gaps and both verifiers', (t) => {
  const { call, start, record, finish, dump, directory } = fixture(t)
  configure(directory, "assignment_recovery: false")
  const { run_id: id } = start('mr:high', { level: 'high', mode: 'standard' })
  const complete = (batch) => record(id, ...batch.dispatch.map(({ pass_id }) => noAlternate(pass_id)))
  const plan = { assignments: ['outcome', 'callers', 'recovery', 'end-to-end'], models: { sol: 'gpt-6.2-sol', astra: 'gpt-6.3-astra' } }
  assert.throws(() => record(id, turns[0]), /Reserve workers/)
  const initial = call('plan', id, plan)
  const astra = (jobs) => assert.ok(jobs.every(({ model, effort }) => model === 'gpt-6.3-astra' && effort === 'high'))
  astra(initial.dispatch)
  assert.deepEqual(call('plan', id, plan).dispatch, [])
  complete(initial)
  assert.throws(() => call('next', id, { gaps: [] }), /phase/)
  assert.equal(call('reflect', id).flexible_turns, 2)
  const gap = call('next', id, { gaps: ['upgrade', 'legacy', 'cache'] })
  astra(gap.dispatch)
  assert.deepEqual(gap.dispatch.map((job) => job.assignment), ['upgrade', 'legacy'])
  complete(gap)
  record(id, { ...candidate, pass_id: 'gap-1' })
  const verification = call('next', id, { gaps: [] })
  astra(verification.dispatch)
  assert.deepEqual(verification.dispatch.map((job) => job.role), ['verifier', 'verifier'])
  complete(verification)
  assert.throws(() => call('next', id, { corrections: ['retry'] }), /exhausted/)
  assert.equal(call('next', id, {}).phase, 'decide')
  record(id, { ...check, pass_id: 'verify-1' }, finding)
  assert.throws(() => finish(id, { uncovered_areas: [] }), /Each verifier/)
  record(id, { ...check, pass_id: 'verify-2' })
  assert.equal(finish(id, { uncovered_areas: [] }).turns, 8)
  assert.equal(call('reflect', id).project_lessons[0].kind, 'late')
  assert.equal(dump(id).passes.length, 8)
})

test('corrections use Astra and High falls back to Sol when Astra is unavailable', (t) => {
  const { call, start, record } = fixture(t)
  const plan = { assignments: ['outcome', 'callers', 'recovery', 'end-to-end'], models: { sol: 'gpt-6.2-sol', astra: 'gpt-6.3-astra' } }
  const { run_id: id } = start('mr:correction', { mode: 'standard', level: 'high' })
  const complete = (batch) => record(id, ...batch.dispatch.map(({ pass_id }) => noAlternate(pass_id)))
  complete(call('plan', id, plan))
  call('reflect', id)
  complete(call('next', id, {}))
  const correction = call('next', id, { corrections: ['repeat without a cache'] })
  assert.equal(correction.dispatch[0].model, 'gpt-6.3-astra')
  plan.models = { sol: 'gpt-6.2-sol' }
  const alternate = start('mr:alternate', { mode: 'standard', level: 'high' })
  const fallback = call('plan', alternate.run_id, plan)
  assert.equal(fallback.dispatch.length, 4)
  assert.ok(fallback.dispatch.every(job => job.model === 'gpt-6.2-sol' && job.effort === 'high'))
})

test('model statistics preserve reported versions and unknown values separately', (t) => {
  const { start, record, stats } = fixture(t)
  const { run_id: id } = start('mr:model-versions')
  for (const [index, observed] of [
    [1, { provider: 'example', actual_model: 'model-family', model_version: 'build-1' }],
    [2, { provider: 'example', actual_model: 'model-family', model_version: 'build-2' }],
    [3, {}],
  ]) {
    const passId = `f${index}`
    record(id, pass(passId, 'finder'), { ...result(passId, passId), ...observed })
  }
  const modelRows = (rows) => rows.map(({ requested_model, actual_model, model_version, turns }) =>
    [requested_model, actual_model, model_version, turns])
  const report = stats()
  const expected = [['example', null, null, 1], ['example', 'model-family', 'build-1', 1],
    ['example', 'model-family', 'build-2', 1]]
  assert.deepEqual(modelRows(report.passes).sort(), expected.sort())
  assert.equal(report.worker_models.length, 3)
  assert.ok(report.worker_models.every(({ run_id }) => run_id === id))
  assert.deepEqual(modelRows(report.worker_models).sort(), expected)
})

test('deployment risks stay assigned or recorded as gaps when no turns remain', (t) => {
  const { call, start, record, finish, dump } = fixture(t)
  const { run_id: id } = start('mr:rollout', { mode: 'standard' })
  const assignment = 'Check migration order, mixed versions and rollback after a new write'
  const uncovered_areas = ['Effective production settings']
  const plan = call('plan', id, { assignments: [assignment] })
  assert.equal(plan.dispatch[0].assignment, assignment)
  record(id, result('initial-1', 'reader'))
  call('reflect', id)
  assert.equal(call('next', id, { gaps: uncovered_areas }).phase, 'verify')
  record(id, result('verify-1', 'verifier'))
  call('next', id, {})
  assert.throws(() => finish(id, { uncovered_areas }), /Uncovered areas/)
  finish(id, { status: 'partial', gaps: 'Production overrides unavailable', uncovered_areas })
  const review = dump(id)
  assert.equal(review.status, 'partial')
  assert.deepEqual(review.uncovered_areas, uncovered_areas)
})

function configure(directory, yaml) {
  const folder = join(directory, 'multi-agent-review', 'var')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'features.yaml'), yaml)
}

test('all features default on and invalid overrides abort before a run is created', (t) => {
  const { directory, start, stats } = fixture(t)
  const defaults = start('mr:defaults', { mode: 'standard' })
  assert.ok(Object.values(defaults.features).every((value) => value === true))
  assert.equal(defaults.planning_checks.length, 8)
  assert.equal(defaults.specialties.length, 1)
  for (const yaml of ['typo: false', 'rollback: no', 'rollback: true\nrollback: false']) {
    configure(directory, yaml)
    assert.throws(() => start('mr:invalid'), /feature|Expected name/)
  }
  assert.equal(stats().rounds.length, 1)
})

test('a run pins its feature combination, worker limits and planning checks', (t) => {
  const { directory, start, call, record, finish, dump, stats } = fixture(t)
  configure(directory, `# experimental profile
rollback: false
production_settings: false
specialized_finders: false
multiple_finders: false
second_verifier: false
model_diversity: false
high_sol_only: false
gap_discovery: false
dedicated_checks: false
corrections: false
out_of_scope_suggestions: false`)
  const run = start('mr:flags', { mode: 'standard', level: 'high' })
  const id = run.run_id
  assert.equal(run.budget.turns, 4)
  assert.deepEqual(run.specialties, [])
  assert.doesNotMatch(run.planning_checks.join(' '), /Rollback|production settings/)
  assert.match(run.planning_checks.join(' '), /Migration order/)
  configure(directory, 'rollback: true')
  const plan = call('plan', id, { assignments: ['migration'], models: { luna: 'gpt-6-luna', sol: 'gpt-6.2-sol', astra: 'gpt-6.3-astra' } })
  assert.equal(plan.dispatch[0].model, 'gpt-6.3-astra')
  assert.throws(() => record(id, { ...result('initial-1', 'finder'), alternate_na: ' ' }), /Cite the constraint/)
  record(id, { ...result('initial-1', 'finder'), alternate_na: 'Fixture has no caller inputs' },
    { ...candidate, pass_id: 'initial-1' })
  assert.match(dump(id).results[0].coverage, /Fixture has no caller inputs/)
  call('reflect', id)
  const verify = call('next', id, { gaps: ['another check'] })
  assert.equal(verify.phase, 'verify')
  assert.deepEqual(verify.dispatch.map((worker) => worker.model), ['gpt-6.3-astra'])
  record(id, result('verify-1', 'verifier'), { ...check, pass_id: 'verify-1' })
  assert.throws(() => call('next', id, { priority: ['d1'] }), /disabled/)
  assert.throws(() => call('next', id, { corrections: ['recheck'] }), /disabled/)
  call('next', id, {})
  assert.throws(() => record(id, { ...finding, scope_status: 'out_of_scope' }), /disabled/)
  record(id, finding)
  finish(id, { uncovered_areas: [] })
  assert.deepEqual(dump(id).features, run.features)
  assert.deepEqual(stats().rounds[0].features, run.features)
  assert.equal(start('mr:next').features.rollback, true)
})

test('shared finder plans exclude history and coordinator checks replace disabled verifier turns', (t) => {
  const { directory, start, call, record, finish } = fixture(t)
  configure(directory, 'isolated_assignments: false\nindependent_verification: false')
  const { run_id: id } = start('mr:coordinator', { mode: 'blind', level: 'medium' })
  const assignments = ['state', 'callers']
  const plan = call('plan', id, { assignments })
  assert.deepEqual(plan.dispatch[0].shared_plan, assignments)
  record(id, result('initial-1', 'a'), result('initial-2', 'b'), { ...candidate, pass_id: 'initial-1' })
  call('reflect', id)
  assert.equal(call('next', id, { gaps: [] }).phase, 'decide')
  assert.throws(() => record(id, finding), /separate completed check/)
  record(id, { ...pass('lead', 'coordinator'), context_mode: 'elephant' }, result('lead', 'coordinator'),
    { ...check, pass_id: 'lead' }, finding)
  assert.equal(finish(id, { uncovered_areas: [] }).turns, 2)
})

function splitVerdicts(t, override) {
  const review = fixture(t)
  if (override) configure(review.directory, override)
  const { call, start, record } = review
  const { run_id: id } = start('mr:split', { level: 'high', mode: 'standard' })
  const { dispatch } = call('plan', id, { assignments: ['limits', 'callers', 'state', 'refunds'] })
  record(id, ...dispatch.map(({ pass_id }) => noAlternate(pass_id)), { ...candidate, pass_id: 'initial-1' })
  call('reflect', id)
  call('next', id, { gaps: [] })
  record(id, result('verify-1', 'first'), result('verify-2', 'second'),
    { ...check, pass_id: 'verify-1' },
    { ...check, pass_id: 'verify-2', verdict: 'rejected', evidence: 'Default limit prevented discount' })
  call('next', id, {})
  return { ...review, id }
}

test('disabling separate verdict resolutions retains opposing checks and the final finding', (t) => {
  const { id, record, finish, dump } = splitVerdicts(t, 'verdict_resolutions: false')
  record(id, finding)
  finish(id, { uncovered_areas: [] })
  assert.equal(dump(id).checks.length, 2)
  assert.equal(dump(id).findings[0].verdict, 'confirmed')
})

test('split verifier verdicts require a coordinator resolution with evidence before completion', (t) => {
  const { id, record, finish, dump } = splitVerdicts(t)
  record(id, finding)
  const complete = () => finish(id, { uncovered_areas: [] })
  assert.throws(complete, /Unresolved verifier conflict.*d1/)
  assert.equal(dump(id).status, 'running')
  const resolution = {
    table: 'verdict_resolutions', defect_id: 'd1', verdict: 'confirmed',
    reason: 'The rejecting verifier tested the default limit instead of an explicit zero.',
    evidence: 'With a zero limit on a 1000 cent order, base charged 1000 and head charged 750.',
  }
  assert.throws(() => record(id, { ...resolution, evidence: '  ' }), /evidence/)
  assert.throws(() => record(id, { ...resolution, reason: null }), /reason/)
  assert.throws(() => record(id, { ...resolution, verdict: 'rejected' }), /match/)
  assert.throws(complete, /Unresolved verifier conflict/)
  record(id, resolution)
  assert.throws(() => record(id, { ...check, pass_id: 'verify-1', method: 'late' }), /before resolving/)
  assert.equal(complete().status, 'complete')
  const review = dump(id)
  assert.equal(review.verdict_resolutions[0].evidence, resolution.evidence)
  assert.equal(review.verdict_resolutions[0].reason, resolution.reason)
  assert.equal(review.checks.length, 2)
  assert.throws(() => record(id, resolution), /frozen/)
})

test('unresolved verifier disagreement can finish as partial with both checks preserved', (t) => {
  const { id, record, finish, dump } = splitVerdicts(t)
  record(id, { ...finding, verdict: 'unknown', reported: false })
  assert.throws(() => finish(id, { uncovered_areas: [] }), /Unresolved verifier conflict/)
  const gaps = 'd1: cannot establish which limit applied'
  finish(id, { status: 'partial', gaps, uncovered_areas: [] })
  const review = dump(id)
  assert.equal(review.status, 'partial')
  assert.equal(review.gaps, gaps)
  assert.deepEqual(review.verdict_resolutions, [])
  assert.equal(review.checks.length, 2)
})

test('a correction can dispute a verifier and each disputed defect needs its own resolution', (t) => {
  const { start, record, finish } = fixture(t)
  const { run_id: id } = start('mr:limits', { level: 'medium' })
  record(id, ...turns, pass('second', 'finder'), result('second', 'reader2'),
    pass('extra', 'correction'), result('extra', 'independent'))
  for (const defect_id of ['lower', 'upper']) {
    record(id, { ...candidate, candidate_id: defect_id, defect_id }, { ...check, defect_id },
      { ...check, defect_id, pass_id: 'extra', verdict: 'rejected', evidence: 'Guard enforced before write' },
      { ...finding, defect_id, verdict: 'rejected', reported: false })
  }
  const resolve = (defect_id) => record(id, {
    table: 'verdict_resolutions', defect_id, verdict: 'rejected',
    reason: 'The first check bypassed the caller guard.',
    evidence: `The public entry point rejected the input beyond the ${defect_id} bound before writing.`,
  })
  resolve('lower')
  assert.throws(() => finish(id), /Unresolved verifier conflict.*upper/)
  resolve('upper')
  assert.equal(finish(id).status, 'complete')
})

test('component overlap outranks recency and one spare turn checks one claim', (t) => {
  const { start, call, record, finish, dump, directory } = fixture(t)
  configure(directory, "assignment_recovery: false")
  for (const path of ['maps/reader.py', 'maps/writer.py', 'cart/reader.py']) {
    const old = start(path).run_id
    record(old, ...turns, { ...candidate, location: path + ':8' }, check, { ...finding, trigger: path })
    finish(old)
  }
  const id = start('mr:focused', { level: 'medium', mode: 'standard' }).run_id
  call('plan', id, { paths: ['maps/reader.py'], assignments: ['maps', 'compatibility'] })
  record(id, result('initial-1', 'a'), result('initial-2', 'b'),
    { ...candidate, pass_id: 'initial-1' },
    { ...candidate, candidate_id: 'c2', defect_id: 'd2', pass_id: 'initial-2' })
  const [hint] = call('reflect', id).coordinator_only
  assert.deepEqual([hint.match, hint.scenario], ['file', 'maps/reader.py'])
  call('next', id, { gaps: [] })
  record(id, result('verify-1', 'v'), { ...check, pass_id: 'verify-1' },
    { ...check, pass_id: 'verify-1', defect_id: 'd2' })
  assert.throws(() => call('next', id, { priority: ['unknown'] }), /Unknown defect/)
  const batch = call('next', id, { priority: ['d1', 'd2'] })
  assert.deepEqual(batch.without_dedicated_check, ['d2'])
  assert.equal(batch.dispatch[0].defect_id, 'd1')
  assert.equal(batch.remaining, 0)
  record(id, result('correction-1', 'isolated'))
  call('next', id, {})
  assert.throws(() => record(id, { ...check, pass_id: 'correction-1', defect_id: 'd2' }), /another claim/)
  assert.throws(() => record(id, finding), /Dedicated check/)
  record(id, { ...check, pass_id: 'correction-1' }, finding, { ...finding, defect_id: 'd2' })
  finish(id, { uncovered_areas: [] })
  assert.equal(dump(id).workflow.dedicated_checks[0].defect_id, 'd1')
})

test('only unused flexible turns can resolve disagreements and repeated timeouts stop dispatch', (t) => {
  const { call, start, record, finish } = fixture(t)
  const { run_id: id } = start('mr:medium', { level: 'medium', mode: 'standard' })
  call('plan', id, { assignments: ['prices', 'compatibility'] })
  record(id, result('initial-1', 'first'), result('initial-2', 'second'))
  call('reflect', id)
  call('next', id, { gaps: [] })
  record(id, result('verify-1', 'verifier'))
  assert.throws(() => call('next', id, { corrections: ['a', 'b'] }), /exhausted/)
  const batch = call('next', id, { corrections: ['check rounding'] })
  assert.equal(batch.remaining, 0)
  record(id, { ...result('correction-1', 'last'), status: 'timeout' })
  for (const attempt of [1, 2]) {
    const [retry] = call('next', id, {}).dispatch
    assert.equal(retry.pass_id, 'correction-1-retry-' + attempt)
    record(id, { ...result(retry.pass_id, retry.pass_id), status: 'timeout' })
  }
  assert.equal(call('next', id, {}).phase, 'partial')
  assert.throws(() => finish(id, { uncovered_areas: [] }), /scheduled verification/)
  finish(id, { status: 'partial', gaps: 'timeout', uncovered_areas: ['rounding'] })
})

test('lessons are private, project-specific, deduplicated and corrected by feedback', (t) => {
  const { call, start, record, finish, stats } = fixture(t)
  for (const subject of ['mr:a', 'mr:a', 'mr:b', 'mr:wrong']) {
    const { run_id: id } = start(subject)
    record(id, ...turns, candidate, check, finding)
    finish(id)
    if (subject === 'mr:wrong')
      record(id, { table: 'feedback', defect_id: 'd1', decision: 'rejected', source: 'owner' })
    if (subject === 'mr:b') record(id,
      { table: 'comparisons', later_review_id: 'peer', reviewer: 'reviewer', comparable: true, reason: 'same', miss_count: 1 },
      { table: 'misses', later_review_id: 'peer', defect_id: 'm1', category: 'state',
        severity: 'major', stage: 'report', evidence: 'lost draft' })
  }
  const gap = start('mr:partial')
  finish(gap.run_id, { status: 'partial', gaps: 'no fixture', uncovered_areas: ['upgrade'] })
  for (const [mode, project] of [['blind', 'checkout'], ['standard', 'other'], ['standard', 'checkout']]) {
    const review = start('mr:next', { mode, project })
    const id = review.run_id
    assert.equal(review.focus, undefined)
    const plan = call('plan', id, { assignments: ['check prices'] })
    assert.ok(!JSON.stringify(plan).includes('lost draft'))
    record(id, result('initial-1', 'reader'))
    const hints = call('reflect', id).coordinator_only
    if (mode === 'blind' || project === 'other') {
      assert.deepEqual(hints, [])
      continue
    }
    assert.deepEqual(hints.map((hint) => [hint.kind, hint.subjects]), [['miss', 1], ['finding', 2], ['gap', 1]])
    const next = call('next', id, { gaps: [], used: [0] })
    assert.ok(!JSON.stringify(next).includes('lost draft'))
    assert.equal(stats().learning.find((row) => row.run_id === id).applied, 1)
  }
})

test('project notes, recurring focus, history and path ranking can be disabled independently', (t) => {
  const { directory, start, record, finish, call } = fixture(t)
  for (const subject of ['mr:a', 'mr:b']) {
    const { run_id: id } = start(subject)
    record(id, ...turns, candidate, check, finding)
    finish(id)
  }
  configure(directory, 'component_history: false')
  writeFileSync(join(directory, 'multi-agent-review/var/projects.json'),
    JSON.stringify([{ projects: ['checkout'], notes: { policy: '/private/policy' } }]))
  function reflect() {
    const run = start('mr:next', { mode: 'standard' })
    call('plan', run.run_id, { assignments: ['check limits'], paths: ['cart.js'] })
    record(run.run_id, result('initial-1', 'reader'))
    return { ...run, ...call('reflect', run.run_id) }
  }
  const project = reflect()
  assert.equal(project.coordinator_only[0].match, 'project')
  assert.equal(project.focus, 'validation')
  assert.ok(project.notes)
  configure(directory, 'project_notes: false\nrecurring_focus: false\nproject_history: false')
  const isolated = reflect()
  assert.equal(isolated.focus, null)
  assert.equal(isolated.notes, undefined)
  assert.deepEqual(isolated.coordinator_only, [])
})

test('a requested existing defect counts, optional improvements never drive focus', (t) => {
  const { start, record, finish, stats, dump } = fixture(t)
  for (const subject of ['mr:11', 'mr:12']) {
    const { run_id: id } = start(subject)
    record(
      id,
      ...turns,
      candidate,
      check,
      { ...finding, pre_existing: true },
      { ...candidate, candidate_id: 'c2', defect_id: 'd2', claim: 'Optional receipt export' },
      { ...finding, defect_id: 'd2', scope_status: 'out_of_scope', verdict: 'unknown' },
      { ...candidate, candidate_id: 'c3', defect_id: 'd3', claim: 'Receipt display issue' },
      { ...check, defect_id: 'd3' },
      { ...finding, defect_id: 'd3', scope_status: 'out_of_scope' },
    )
    finish(id)
    assert.equal(dump(id).findings.find((row) => row.defect_id === 'd3').scope_status, 'out_of_scope')
  }
  const summary = stats()
  assert.deepEqual(summary.recurring, [])
  for (const row of summary.rounds)
    assert.deepEqual([row.unique_claims, row.confirmed, row.reported, row.out_of_scope], [3, 1, 1, 2])
})

test('missing scope is refused and an undecided scope cannot pass as complete', (t) => {
  const { start, record, finish } = fixture(t)
  const { run_id: id } = start('mr:13')
  record(id, ...turns, candidate, check)
  assert.throws(() => record(id, { ...finding, scope_status: undefined }), /scope_status/)
  record(id, { ...finding, scope_status: 'needs_decision' })
  assert.throws(() => finish(id), /Incomplete/)
})

test('one worker playing both roles cannot complete a clean review', (t) => {
  const { start, record, finish } = fixture(t)
  const { run_id: id } = start('mr:14')
  record(id, ...turns.slice(0, 3), result('v', 'reader'))
  assert.throws(() => finish(id), /Incomplete/)
})

test('distinct changes drive focus, duplicate claims and repeat rounds do not', (t) => {
  const { start, record, finish, stats, dump, directory } = fixture(t)
  for (const [subject, round] of [
    ['mr:1', 1],
    ['mr:1', 2],
    ['mr:2', 1],
  ]) {
    const r = start(subject)
    assert.equal(r.round, round)
    assert.equal(r.focus, null)
    record(r.run_id, ...turns, candidate, { ...candidate, candidate_id: 'c2' }, check, finding)
    finish(r.run_id)
    assert.equal(dump(r.run_id).candidates.length, 2)
    assert.throws(() => record(r.run_id, check), /frozen/)
  }
  assert.deepEqual(stats().recurring, [{ category: 'validation', subjects: 2 }])
  const next = start('mr:3')
  assert.equal(next.focus, 'validation')
  assert.equal(start('mr:4', { project: 'other' }).focus, null)
  assert.equal(statSync(join(directory, 'multi-agent-review', 'reviews.sqlite3')).mode & 0o777, 0o600)
})

test('missing telemetry stays null, per-call usage sums, aborted passes cannot pass', (t) => {
  const { start, record, finish, dump } = fixture(t)
  const { run_id: id } = start('mr:5')
  record(id, turns[0], { ...turns[1], input_tokens_by_call: [4000, 9000, 6000] }, turns[2])
  assert.throws(() => finish(id), /Incomplete/)
  const [r] = dump(id).results
  assert.equal(r.total_input_tokens, 19000)
  assert.equal(r.peak_input_tokens, 9000)
  assert.equal(r.output_tokens, null)
  assert.equal(r.actual_model, null)
  assert.equal(dump(id).status, 'running')
  finish(id, { status: 'partial', gaps: 'verifier timed out' })
  assert.equal(dump(id).status, 'partial')
})

test('a self-check cannot confirm a finding and an invalid batch rolls back', (t) => {
  const { start, record, dump } = fixture(t)
  const { run_id: id } = start('mr:6')
  record(id, ...turns, candidate)
  assert.throws(() => record(id, { ...check, pass_id: 'f' }, finding), /separate/)
  assert.equal(dump(id).checks.length, 0)
  assert.throws(() => record(id, { ...finding, category: 'unclassified' }), /category/)
})

test('open decisions block completion, later answers preserve the original status', (t) => {
  const { start, record, finish, stats, dump } = fixture(t)
  const { run_id: id } = start('mr:7')
  const q = {
    table: 'questions',
    category: 'retry',
    question: 'Which cutoff?',
    reason: 'no rule',
    owner: 'release manager',
    blocking: true,
  }
  record(
    id,
    ...turns,
    ...['user_input', 'product_decision', 'production_decision'].map((kind) => ({
      ...q,
      kind,
      question_id: kind,
    })),
  )
  assert.throws(() => finish(id), /Incomplete/)
  finish(id, { status: 'partial', gaps: 'pending decisions' })
  record(id, {
    table: 'resolutions',
    question_id: 'production_decision',
    answer: 'one hour',
    source: 'release manager',
  })
  assert.equal(
    stats().questions.reduce((a, b) => a + b.open, 0),
    2,
  )
  assert.equal(dump(id).status, 'partial')
  assert.deepEqual(stats().recurring, [])
})

test('only comparable reviews enter the miss rate, human feedback can invalidate a signal', (t) => {
  const { start, record, finish, stats } = fixture(t)
  const comparison = {
    table: 'comparisons',
    later_review_id: 'review',
    reviewer: 'peer',
    model: 'external',
    comparable: 1,
    reason: 'same revision',
  }
  const miss = {
    table: 'misses',
    later_review_id: 'review',
    defect_id: 'd2',
    category: 'state',
    severity: 'major',
    stage: 'verification',
    evidence: 'lost result',
  }
  for (const i of [0, 1, 2]) {
    const { run_id: id } = start('mr:' + i)
    record(id, ...turns, candidate, check, finding)
    finish(id)
    record(id, { table: 'feedback', defect_id: 'd1', decision: 'rejected', source: 'owner' })
    if (i === 0) record(id, { ...comparison, miss_count: 0 })
    if (i === 1) {
      assert.throws(() => record(id, { ...comparison, miss_count: 1 }), /together/)
      record(id, { ...comparison, miss_count: 1 }, miss)
    }
    if (i === 2) record(id, { ...comparison, comparable: 0, reason: 'head changed' })
  }
  assert.equal(stats().comparisons[0].fraction_with_misses, 0.5)
  assert.deepEqual(stats().recurring, [{ category: 'state', subjects: 1 }])
  assert.equal(stats().misses[0].stage, 'verification')
})

test('one round credits new gap discoveries once and waits for comparable evidence', (t) => {
  const { start, record, finish, stats } = fixture(t)
  const { run_id: id } = start('mr:coverage', { level: 'medium' })
  record(id,
    { ...turns[0], discovery_wave: 'initial' }, turns[1],
    { ...pass('f2', 'finder'), discovery_wave: 'initial' }, result('f2', 'caller'),
    { ...pass('g', 'finder'), discovery_wave: 'gap' }, result('g', 'upgrade'),
    candidate, { ...candidate, pass_id: 'g', candidate_id: 'duplicate' },
    { ...candidate, pass_id: 'g', candidate_id: 'c2', defect_id: 'd2' },
    ...turns.slice(2), check, finding, { ...check, defect_id: 'd2' }, { ...finding, defect_id: 'd2' },
  )
  assert.equal(finish(id, { uncovered_areas: [] }).turns, 4)
  const summary = () => stats().discovery[0]
  const row = summary()
  assert.deepEqual([row.initial_yield, row.gap_yield, row.valid_reported, row.known_recall], [1, 1, 2, null])
  for (const later_review_id of ['peer1', 'peer2']) {
    record(id,
      { table: 'comparisons', later_review_id, reviewer: 'peer', comparable: true, reason: 'same snapshot', miss_count: 1 },
      { table: 'misses', later_review_id, defect_id: 'd3', category: 'retry', severity: 'major',
        stage: 'discovery', evidence: 'duplicate order' },
    )
  }
  assert.equal(summary().known_recall, 2 / 3)
  record(id, { table: 'feedback', defect_id: 'd2', decision: 'rejected', source: 'owner' })
  assert.equal(summary().known_recall, 0.5)
})

test('a gap finder cannot replace an initial finder and uncovered risks remain visible', (t) => {
  const { start, record, finish, stats } = fixture(t)
  const { run_id: id } = start('mr:gap', { level: 'medium' })
  record(id, ...turns, { ...pass('g', 'finder'), discovery_wave: 'gap' }, result('g', 'upgrade'))
  assert.throws(() => finish(id), /Incomplete/)
  const uncovered_areas = ['search.republish']
  assert.throws(() => finish(id, { uncovered_areas }), /Uncovered areas/)
  finish(id, { status: 'partial', gaps: 'search unavailable', uncovered_areas })
  assert.deepEqual(stats().discovery[0].uncovered_areas, uncovered_areas)
})

test('medium and high require all roles and accept bounded corrections', (t) => {
  const { start, record, finish } = fixture(t)
  for (const [level, n, v, extra] of [
    ['medium', 2, 1, 1],
    ['high', 4, 2, 2],
  ]) {
    const { run_id: id } = start('mr:8', { level })
    const roles = [
      ...Array(n).fill('finder'),
      ...Array(v).fill('verifier'),
      ...Array(extra).fill('correction'),
    ]
    record(id, ...roles.flatMap((role, i) => [pass(String(i), role), result(String(i), 'worker' + i)]))
    assert.throws(() => finish(id, { stale: 1 }), /freshness/)
    assert.equal(finish(id).turns, n + v + extra)
  }
})

test('the installed release and exact rules are pinned when a review starts', (t) => {
  const { start, stats, dump, finish } = fixture(t)
  const run = start('mr:version', { mode: 'blind' })
  assert.match(run.skill_version, /^\d+\.\d+\.\d+$/)
  const review = dump(run.run_id)
  assert.equal(review.skill_version, run.skill_version)
  assert.match(review.rules_revision, /^[0-9a-f]{64}$/)
  assert.equal(stats().rounds[0].skill_version, run.skill_version)
  assert.throws(() => start('mr:override', { skill_version: '9.9.9' }), /Unexpected start field/)
  assert.throws(() => finish(run.run_id, { status: 'failed', gaps: 'stopped', skill_version: '9.9.9' }), /pinned/)
})

test('a review started before migration can finish without invented scope or context', (t) => {
  const { start, record, finish, dump, stats, directory } = fixture(t)
  const { run_id: id } = start('mr:legacy')
  record(id, ...turns, candidate, check)
  const db = new DatabaseSync(join(directory, 'multi-agent-review', 'reviews.sqlite3'))
  db.exec(`UPDATE runs SET schema='mr_review_v1';
    DROP VIEW recurring;
    ALTER TABLE brief_metrics DROP COLUMN applied_signals;
    INSERT INTO brief_metrics(run_id,pass_id,brief_bytes)
      SELECT run_id,pass_id,123 FROM passes LIMIT 1;
    ALTER TABLE runs DROP COLUMN skill_version;
    ALTER TABLE runs DROP COLUMN features;
    ALTER TABLE runs DROP COLUMN worker_budget;
    ALTER TABLE runs DROP COLUMN uncovered_areas;
    ALTER TABLE passes DROP COLUMN discovery_wave;
    ALTER TABLE findings DROP COLUMN scope_status;
    ALTER TABLE passes DROP COLUMN context_mode;`)
  db.close()
  record(id, { ...finding, scope_status: undefined })
  finish(id)
  assert.equal(dump(id).brief_metrics[0].applied_signals, null)
  assert.equal(dump(id).brief_metrics[0].brief_bytes, 123)
  assert.equal(dump(id).skill_version, null)
  assert.equal(dump(id).features, null)
  assert.equal(dump(id).passes[0].context_mode, null)
  assert.equal(stats().rounds[0].out_of_scope, null)
  assert.equal(stats().rounds[0].confirmed, 1)
  assert.equal(dump(start('mr:new').run_id).schema, 'mr_review_v2')
})

test('a complete round needs fresh discovery and verification', (t) => {
  const { start, record, finish } = fixture(t)
  for (const i of [0, 2]) {
    const { run_id: id } = start('mr:context')
    record(id, ...turns.map((row, index) => (index === i ? { ...row, context_mode: 'elephant' } : row)))
    assert.throws(() => finish(id), /Incomplete/)
  }
})

test('a medium review cannot count an Elephant as its second finder or correction', (t) => {
  const { start, record, finish } = fixture(t)
  for (const role of ['finder', 'correction']) {
    const { run_id: id } = start('mr:isolated', { level: 'medium' })
    record(id, ...turns)
    if (role === 'correction') record(id, pass('f2', 'finder'), result('f2', 'second'))
    record(id, { ...pass('extra', role), context_mode: 'elephant' }, result('extra', 'historian'))
    assert.throws(() => finish(id), /Incomplete/)
    finish(id, { status: 'partial', gaps: 'reviewer saw project history' })
  }
})

test('only the coordinator can use history after independent discovery', (t) => {
  const { start, record, finish, stats } = fixture(t)
  for (const subject of ['mr:a', 'mr:b']) {
    const { run_id: id } = start(subject)
    record(id, ...turns, candidate, { ...candidate, candidate_id: 'duplicate' }, check, finding)
    finish(id)
  }
  const { run_id: id, focus } = start('mr:c', { level: 'medium' })
  assert.equal(focus, 'validation')
  assert.throws(() => record(id, { ...turns[0], prior_findings_seen: true }), /fresh context/)
  assert.throws(() => record(id, { ...turns[0], focus_applied: true }), /fresh context/)
  const memory = { ...pass('memory', 'coordinator'), context_mode: 'elephant', focus_applied: true }
  assert.throws(() => record(id, { ...memory, role: 'finder' }), /coordinator/)
  assert.throws(() => record(id, { ...turns[2], focus_applied: true }), /coordinator/)
  record(id, ...turns, pass('f2', 'finder'), result('f2', 'second'), memory, result('memory', 'lead'))
  assert.throws(() => record(id, { ...memory, pass_id: 'again' }), /once per round/)
  finish(id)
  const { rounds, passes } = stats()
  const finders = passes.filter((p) => p.level === 'medium' && p.role === 'finder')
  assert.deepEqual(finders.map((p) => [p.context_mode, p.turns]), [['goldfish', 2]])
  assert.equal(rounds.find((r) => r.run_id === id).focus_used, 1)
  const first = rounds.find((r) => r.subject === 'mr:a')
  assert.deepEqual([first.candidates, first.unique_claims, first.confirmed, first.reported], [2, 1, 1, 1])
})

test('failed setup and stale findings do not select a focus', (t) => {
  const { start, record, finish, stats } = fixture(t)
  const failed = start('mr:failed', { head_sha: null })
  finish(failed.run_id, { status: 'failed', stale: null, gaps: 'access denied' })
  const stale = start('mr:stale')
  record(stale.run_id, ...turns, candidate, check, finding)
  finish(stale.run_id, { status: 'partial', stale: true, gaps: 'head changed' })
  assert.deepEqual(stats().recurring, [])
})

test('only an exact repository match returns private links, outside the run record', (t) => {
  const { directory, start, dump, stats } = fixture(t)
  const project = 'shop/checkout'
  const notes = { checklist: '/private/notes/Cart review.md' }
  assert.equal(start('mr:1', { project }).notes, undefined)
  const folder = join(directory, 'multi-agent-review', 'var')
  mkdirSync(folder)
  writeFileSync(join(folder, 'projects.json'), JSON.stringify([{ projects: [project], notes }]))
  const linked = start('mr:2', { project })
  assert.deepEqual(linked.notes, notes)
  assert.equal(start('mr:3', { project: 'shop/checkout-copy' }).notes, undefined)
  assert.equal(start('mr:4', { project: 'other/checkout' }).notes, undefined)
  const generic = start('mr:5')
  assert.equal(generic.notes, undefined)
  assert.ok(!JSON.stringify(dump(linked.run_id)).includes(notes.checklist))
  assert.ok(!JSON.stringify(stats(project)).includes(notes.checklist))
})

test('invalid and ambiguous note mappings leave recording available', (t) => {
  const { directory, start, dump } = fixture(t)
  const folder = join(directory, 'multi-agent-review', 'var')
  mkdirSync(folder, { recursive: true })
  const group = { projects: ['checkout'], notes: { design: '/private/plan.md' } }
  for (const data of [
    'broken',
    JSON.stringify([group, group]),
    JSON.stringify([{ ...group, notes: { design: 'relative' } }]),
  ]) {
    writeFileSync(join(folder, 'projects.json'), data)
    const review = start('mr:1')
    assert.ok(review.notes_warning)
    assert.equal(review.notes, undefined)
    assert.equal(dump(review.run_id).status, 'running')
  }
})
