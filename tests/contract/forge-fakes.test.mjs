import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, REPO, failure } from '../harness.mjs'

const { differences, fieldPaths, loadReal, loadShapes, queryFields } = await import(join(REPO, 'scripts', 'fakes', 'shape.ts'))
const { githubArgs, BranchState } = await import(join(CONF, 'services', 'monitors', 'forge.ts'))
const { gitlabPipeline } = await import(join(CONF, 'services', 'monitors', 'checks.ts'))
const { JobState, githubJobState, gitlabJobState, gitlabPipe } = await import(join(CONF, 'services', 'monitors', 'pipelines.ts'))
const { Why, callFailed } = await import(join(CONF, 'core', 'forge.ts'))
const { PrGitHub } = await import(join(CONF, 'services', 'watchers', 'pr-forge.ts'))

const FAKES = join(REPO, 'tests', 'fixtures', 'forge')
const FAKE = join(FAKES, 'fake-forge.mjs')
const REFRESH = 'Compare with the real commands: npm run fakes. Then change tests/fixtures/forge/shapes.json, the fakes and the code together.'
const shapes = loadShapes()
const real = loadReal()
const fakes = [
  { cli: 'gh', name: 'graphql', file: 'gh-graphql.json' },
  ...['gh', 'glab'].flatMap(cli =>
    readdirSync(join(FAKES, cli))
      .filter(f => f.endsWith('.json'))
      .map(f => ({ cli, name: f.replace(/\.json$/, ''), file: `${cli}/${f}` })),
  ),
]
const shapeOf = ({ cli, name }) => Object.values(shapes[cli]).filter(r => r.fake && new RegExp(r.fake).test(name))
const run = (args, env = {}) => spawnSync(process.execPath, [FAKE, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })

test('every fake answer has the fields, types and statuses the real command gives, and no others', () => {
  const bad = []
  for (const fake of fakes) {
    const found = shapeOf(fake)
    if (found.length !== 1) bad.push(`${fake.file}: ${found.length} shapes in shapes.json match it, not one`)
    else {
      const answer = JSON.parse(readFileSync(join(FAKES, fake.file), 'utf8'))
      bad.push(...new Set(differences(answer, found[0].shape, { parts: shapes.parts, enums: real.enums, isFake: true }).map(d => `${fake.file}: ${d}`)))
    }
  }
  assert.deepEqual(bad, [], failure(REFRESH, bad))
})

test('a GraphQL query asks for exactly the fields its recorded answer has', () => {
  const queries = { prs: githubArgs('github.com').find(a => a.startsWith('query=')), threads: PrGitHub.THREADS_QUERY }
  for (const [name, query] of Object.entries(queries)) {
    const asked = fieldPaths(queryFields(query), {}).sort()
    const { data } = shapes.gh[name].shape
    assert.deepEqual(asked, fieldPaths(data, shapes.parts).sort(), `The ${name} query and shapes.json differ. ${REFRESH}`)
  }
})

test('every GitLab pipeline status is shown as a pipeline, by the PR list and by Monitors', () => {
  const want = { SUCCESS: 'passed', FAILED: 'failed', CANCELED: 'canceled', CANCELING: 'canceled', RUNNING: 'running', MANUAL: 'manual' }
  for (const status of real.enums.gitlab.PipelineStatusEnum) {
    const word = status.toLowerCase()
    assert.equal(gitlabPipeline({ id: 1, status: word }, []).state, status === 'SKIPPED' ? 'none' : (want[status] ?? 'pending'), `the PR list, ${word}`)
    assert.equal(gitlabPipe({ id: 1, status: word }, [], 'gitlab.example.com', 'a/b').state, status === 'SKIPPED' ? 'skipped' : (want[status] ?? 'pending'), `Monitors, ${word}`)
  }
})

test('every job status and conclusion of the real forges has the state it should, so a passing one never reads as failed', () => {
  const gitlab = { RUNNING: 'running', SUCCESS: 'success', FAILED: 'failed', CANCELED: 'canceled', CANCELING: 'canceled', SKIPPED: 'skipped', MANUAL: 'manual', PENDING: 'pending' }
  for (const status of real.enums.gitlab.CiJobStatus) assert.equal(gitlabJobState(status.toLowerCase()), gitlab[status] ?? JobState.Waiting, status)
  const github = { SUCCESS: 'success', NEUTRAL: 'success', SKIPPED: 'skipped', CANCELLED: 'canceled', STALE: 'canceled', ACTION_REQUIRED: 'manual', FAILURE: 'failed', TIMED_OUT: 'failed', STARTUP_FAILURE: 'failed' }
  assert.deepEqual(real.enums.github.CheckConclusionState, Object.keys(github).sort(), 'GitHub has another conclusion now: say what it means in githubJobState and here')
  for (const [conclusion, state] of Object.entries(github)) assert.equal(githubJobState('completed', conclusion.toLowerCase()), state, conclusion)
  const statuses = { COMPLETED: null, IN_PROGRESS: 'running', PENDING: 'pending', QUEUED: 'pending', REQUESTED: 'pending', WAITING: 'manual' }
  assert.deepEqual(real.enums.github.CheckStatusState, Object.keys(statuses).sort(), 'GitHub has another check status now: say what it means in githubJobState and here')
  for (const [status, state] of Object.entries(statuses)) if (state) assert.equal(githubJobState(status.toLowerCase(), ''), state, status)
})

test('the merge states Dominus acts on are words the real forges use', () => {
  const { MergeStateStatus, MergeableState } = real.enums.github
  assert.deepEqual(['DIRTY', 'BEHIND'].filter(s => !MergeStateStatus.includes(s)), [])
  assert.deepEqual(['CONFLICTING', 'MERGEABLE'].filter(s => !MergeableState.includes(s)), [])
  assert.deepEqual(['CONFLICT', 'NEED_REBASE', 'MERGEABLE', 'REQUESTED_CHANGES', 'CHECKING', 'UNCHECKED', 'PREPARING', 'APPROVALS_SYNCING'].filter(s => !real.enums.gitlab.DetailedMergeStatus.includes(s)), [])
  assert.deepEqual(Object.values(BranchState).sort(), ['behind', 'conflict', 'ok', 'unknown'])
})

test('Dominus reads the real commands’ errors for what they are, and the fakes fail the same way', () => {
  const said = {
    'gh missing': [Why.Failed, 404, ['gh', 'api', '--hostname', 'github.com', 'repos/a/gone']],
    'glab missing': [Why.Failed, 404, ['glab', 'api', '--hostname', 'gitlab.com', 'projects/a%2Fgone']],
    'gh logged out': [Why.Auth, 0, ['gh', 'api', 'user']],
    'glab logged out': [Why.Auth, 401, ['glab', 'api', 'user']],
  }
  assert.deepEqual(Object.keys(said), Object.keys(real.errors))
  for (const [name, [why, http, args]] of Object.entries(said)) {
    const { exit, out, err } = real.errors[name]
    const failed = callFailed({ ok: false, out, err, exit }, args)
    assert.deepEqual([failed.why, failed.http], [why, http], name)
    const fake = run(args, name.endsWith('out') ? { FAKE_FORGE_DOWN: args[0] } : {})
    assert.deepEqual({ exit: fake.status, out: fake.stdout, err: fake.stderr }, { exit, out, err }, `the fake, ${name}`)
  }
})

test('the fakes take only flags the real command has, and refuse any other', () => {
  const [, known] = /^const KNOWN = (\[.*\])$/m.exec(readFileSync(FAKE, 'utf8')) ?? []
  assert.ok(known, 'fake-forge.mjs lists the flags it takes in KNOWN')
  for (const cli of ['gh', 'glab']) {
    assert.deepEqual(JSON.parse(known.replaceAll("'", '"')).filter(f => !real.flags[`${cli} api`].includes(f)), [], `${cli} api has no such flag`)
    assert.ok(real.flags[`${cli} auth status`].includes('--hostname'))
    const { status, stderr } = run([cli, 'api', '--host-name', 'github.com', 'user'])
    assert.equal(status, 1)
    assert.match(stderr, /unknown flag: --host-name/)
  }
})
