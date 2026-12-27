import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, REPO, failure } from '../harness.mjs'

import { differences, fieldPaths, loadReal, loadShapes, queryFields } from '../../scripts/fakes/shape.ts'
const { githubArgs, gitlabPr, parseGithub } = await import('../../backend/services/monitors/forge.ts')
const { gitlabPipeline } = await import(join(CONF, 'services', 'monitors', 'checks.ts'))
const { JobState, githubJobState, gitlabJobState, gitlabPipe } = await import(join(CONF, 'services', 'monitors', 'pipelines.ts'))
const { gitlabMine } = await import(join(CONF, 'services', 'monitors', 'autowatch.ts'))
const { FLAGS } = await import(join(REPO, 'tests', 'fixtures', 'forge', 'writes.ts'))
const { Why, callFailed } = await import(join(CONF, 'core', 'forge.ts'))
const { PrGitHub, PrGitLab } = await import(join(CONF, 'services', 'watchers', 'pr-forge.ts'))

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
    const { data } = /** @type {{ data: import("../../scripts/fakes/shape.ts").Shape }} */ (shapes.gh[name].shape)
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

test('every merge state of the real forges says whether a PR conflicts or is behind, in the PR list and to its watcher', async () => {
  const { MergeStateStatus, MergeableState } = real.enums.github
  const node = JSON.parse(readFileSync(join(FAKES, 'gh-graphql.json'), 'utf8')).data.mine.nodes[0]
  const stateOf = more => parseGithub({ data: { viewer: { login: 'jd' }, mine: { nodes: [{ ...node, ...more }] } } }, 'github.com')?.prs[0]?.branch.state
  const github = { DIRTY: 'conflict', BEHIND: 'behind' }
  for (const s of MergeStateStatus) assert.equal(stateOf({ mergeable: 'MERGEABLE', mergeStateStatus: s }), github[s] ?? 'ok', s)
  for (const s of MergeableState) assert.equal(stateOf({ mergeable: s, mergeStateStatus: 'UNKNOWN' }), { CONFLICTING: 'conflict', MERGEABLE: 'ok' }[s] ?? 'unknown', s)
  const [mr] = JSON.parse(readFileSync(join(FAKES, 'glab', 'merge_requests_mine.json'), 'utf8')).slice(1)
  const gitlab = { CONFLICT: 'conflict', NEED_REBASE: 'behind', MERGEABLE: 'ok' }
  for (const s of real.enums.gitlab.DetailedMergeStatus) {
    const shown = gitlabPr({ ...mr, detailed_merge_status: s.toLowerCase() }, { mr: null, approvals: null, discussions: null, jobs: null }, 'gitlab.example.com')
    assert.ok(shown, s)
    assert.deepEqual([shown.branch.state, shown.reviews.changes], [gitlab[s] ?? 'unknown', s === 'REQUESTED_CHANGES'], s)
  }
  const log = { debug() {}, warn() {}, info() {}, error() {}, enabled: () => false }
  const sha = 'a'.repeat(40)
  const watched = async (forge, answers) => {
    const found = await new forge('host', 'jd/gizmo', log, async cmd => JSON.stringify(cmd.includes('graphql') ? { data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } } } : (Object.entries(answers).find(([path]) => cmd.at(-1).includes(path))?.[1] ?? []))).snapshot(1)
    return [found.conflict, found.needs_rebase]
  }
  const repo = { full_name: 'jd/gizmo' }
  for (const s of MergeStateStatus) {
    const pull = { state: 'open', merged: false, html_url: 'u', title: 't', mergeable: true, mergeable_state: s.toLowerCase(), head: { ref: 'x', sha, repo }, base: { ref: 'main', repo } }
    const answers = { '/pulls/1/reviews': [], '/pulls/1': pull, '/compare/': { behind_by: 0 }, '/check-runs': { check_runs: [] }, '/status': { total_count: 0, statuses: [] }, '/actions/runs': { workflow_runs: [] } }
    assert.deepEqual(await watched(PrGitHub, answers), s === 'UNKNOWN' ? [null, null] : [s === 'DIRTY', s === 'BEHIND'], `the watcher, ${s}`)
  }
  const unsettled = ['CHECKING', 'UNCHECKED', 'PREPARING', 'APPROVALS_SYNCING']
  for (const s of real.enums.gitlab.DetailedMergeStatus) {
    const answers = { '/approvals': { approved_by: [] }, '/discussions': [], '/merge_requests/1': { ...mr, source_project_id: 1, target_project_id: 1, diverged_commits_count: 0, head_pipeline: null, detailed_merge_status: s.toLowerCase() } }
    assert.deepEqual(await watched(PrGitLab, answers), unsettled.includes(s) ? [null, null] : [s === 'CONFLICT', s === 'NEED_REBASE'], `the watcher, ${s}`)
  }
})

test('a pipeline GitLab still works on is watched when you started it, and one it is canceling is not', () => {
  const ended = ['SUCCESS', 'FAILED', 'CANCELED', 'CANCELING', 'SKIPPED']
  for (const s of real.enums.gitlab.PipelineStatusEnum) {
    const [mine] = gitlabMine([{ id: 1, web_url: 'u', status: s.toLowerCase(), source: 'push', user: { username: 'jd' } }], 'gitlab.example.com', 'a/b', 'jd')
    assert.equal(mine.isLive, !ended.includes(s), s)
  }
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

test('the fakes take only flags the real command has, and refuse any other flag and any write Dominus should not send', () => {
  for (const cli of ['gh', 'glab']) {
    assert.deepEqual(FLAGS.filter(f => !real.flags[`${cli} api`].includes(f)), [], `${cli} api has no such flag`)
    assert.ok(real.flags[`${cli} auth status`].includes('--hostname'))
    const { status, stderr } = run([cli, 'api', '--host-name', 'github.com', 'user'])
    assert.equal(status, 1)
    assert.match(stderr, /unknown flag: --host-name/)
  }
  const reply = path => run(['gh', 'api', '--hostname', 'github.com', '-X', 'POST', path, '-f', 'body=hi'])
  assert.equal(reply('repos/jd/gizmo/issues/77/comments').status, 0)
  assert.match(reply('repos/jd/gizmo/issues/77/comment').stderr, /is no write in/)
  assert.match(reply('repos/jd/gizmo/pulls/77/comments').stderr, /no commit_id/)
})
