import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { type Runner, run } from '../../core/proc.ts'
import { type Pipe, gitlabPipe, githubPipe, parsePipeTarget, pipelinesClient, targetLabel } from './pipelines.ts'
import { type Found, branchKey, newestPerPr, onOpenPr, refMatches } from './pipe-sources.ts'
import { GITLAB_HOST, LOGIN, PROJECT, pullUrl, TEAM_PROJECT } from '../../../tests/fixtures/names.ts'

const FIXTURES = join(import.meta.dirname, '../../../tests/fixtures/forge')
const FAKE = join(FIXTURES, 'fake-forge.mjs')
const DIR = mkdtempSync(join(tmpdir(), 'pipelines-'))
after(() => rmSync(DIR, { recursive: true, force: true }))
const CALLS = join(DIR, 'calls')
process.env.FAKE_FORGE_CALLS = CALLS
const calls = (): string[][] => readFileSync(CALLS, 'utf8').trim().split('\n').map(l => JSON.parse(l))

const json = (name: string): unknown => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8').replace(/"@-\d+[mhd]"/g, '"2026-11-11T12:00:00.000Z"'))
const logged: [string, string, Record<string, unknown>][] = []
const log = {
  debug: (m: string, f: Record<string, unknown> = {}) => logged.push(['debug', m, f]),
  info: (m: string, f: Record<string, unknown> = {}) => logged.push(['info', m, f]),
  warn: (m: string, f: Record<string, unknown> = {}) => logged.push(['warn', m, f]),
  error: (m: string, f: Record<string, unknown> = {}) => logged.push(['error', m, f]),
}
const client = pipelinesClient({ run: ([cli = '', ...args], opts) => run(['node', FAKE, cli, ...args], opts), log })

test('a GitLab pipeline: stages in the order they ran, its manual jobs the gates, a tag a tag', () => {
  const p = gitlabPipe((json('glab/projects_platform%2Fapi_pipelines.json') as unknown[])[0], json('glab/projects_platform%2Fapi_pipelines_4512_jobs.json'), GITLAB_HOST, TEAM_PROJECT, { tag: true })!
  assert.deepEqual(
    p.stages.map(s => [s.name, s.state]),
    [
      ['build', 'passed'],
      ['test', 'passed'],
      ['scan', 'passed'],
      ['deploy', 'manual'],
      ['notify', 'waiting'],
    ],
  )
  assert.deepEqual(
    p.gates.map(g => [g.kind, g.id, g.name, g.stage, g.sha.slice(0, 7)]),
    [
      ['job', '9001', 'deploy:prod-1', 'deploy', '8c41d2e'],
      ['job', '9002', 'deploy:prod-2', 'deploy', '8c41d2e'],
    ],
  )
  assert.equal(p.trigger, 'tag')
  assert.equal(p.state, 'manual')
  assert.deepEqual([p.tally?.manual, p.tally?.waiting, p.tally?.job], [2, 1, 'deploy:prod-1'])
  assert.deepEqual(p.broken, [])
  const running = gitlabPipe({ id: 1, ref: 'main', status: 'running', source: 'schedule' }, json('glab/projects_platform%2Fapi_pipelines_4510_jobs.json'), 'h', 'p')!
  assert.deepEqual(running.stages.find(s => s.name === 'security'), { name: 'security', state: 'running', done: 2, total: 3 })
  assert.equal(running.trigger, 'schedule')
  assert.equal(gitlabPipe({}, [], 'h', 'p'), null)
})

test('a GitHub run: each job a stage, the deployments you may approve its gates', () => {
  const runs = (json('gh/repos_jd_gizmo_actions_runs_pr.json') as { workflow_runs: unknown[] }).workflow_runs
  const p = githubPipe(runs[0], json('gh/repos_jd_gizmo_actions_runs_601_jobs.json'), json('gh/repos_jd_gizmo_actions_runs_601_pending_deployments.json'), 'github.com', PROJECT, { pr: pullUrl(77), prRef: '#77' })!
  assert.deepEqual(
    p.stages.map(s => s.state),
    ['passed', 'passed', 'manual'],
  )
  assert.deepEqual(p.gates, [{ id: '31', kind: 'deployment', name: 'staging', stage: '', env: 'staging', sha: '4f2a1c9b8e7d6c5b4a39281706f5e4d3c2b1a090', url: 'https://github.com/jd/gizmo/actions/runs/601' }])
  assert.equal(p.state, 'manual')
  assert.equal(p.trigger, 'pr')
  const nightly = githubPipe((json('gh/repos_jd_dot-demo_actions_runs.json') as { workflow_runs: unknown[] }).workflow_runs[0], json('gh/repos_jd_dot-demo_actions_runs_501_jobs.json'), [], 'github.com', 'jd/dot-demo')!
  assert.equal(nightly.state, 'failed')
  assert.equal(nightly.failed, 'e2e')
  assert.deepEqual([nightly.tally?.passed, nightly.tally?.failed, nightly.tally?.job], [1, 1, 'e2e'])
  assert.deepEqual(nightly.broken?.map(j => j.name), ['e2e'])
  assert.equal(nightly.trigger, 'schedule')
  assert.deepEqual(
    nightly.stages.map(s => s.state),
    ['passed', 'failed', 'skipped'],
  )
  assert.deepEqual(githubPipe(runs[0], {}, [{ environment: { id: 9, name: 'prod' }, current_user_can_approve: false }], 'h', 'p')!.gates, [])
})

test('refs: the default branch by name, and globs', () => {
  assert.equal(refMatches('main', ['default branch'], 'main'), true)
  assert.equal(refMatches('develop', ['default branch'], 'main'), false)
  assert.equal(refMatches('v2.14.0', ['v*'], 'main'), true)
  assert.equal(refMatches('release/2026', ['release/*'], 'main'), true)
  assert.equal(refMatches('jd/rate-limit', ['default branch', 'v*'], 'main'), false)
})

test('a pipeline target: a pipeline or run address, or [host/]project@ref', () => {
  assert.deepEqual(parsePipeTarget('https://gitlab.example.com/platform/api/-/pipelines/4512'), {
    url: 'https://gitlab.example.com/platform/api/-/pipelines/4512',
    forge: 'gl',
    host: GITLAB_HOST,
    project: TEAM_PROJECT,
    ref: '',
    id: 4512,
  })
  assert.equal(parsePipeTarget('https://github.com/jd/gizmo/actions/runs/601')?.forge, 'gh')
  assert.deepEqual(parsePipeTarget('platform/api@v2.14.0'), { url: '', forge: '', host: '', project: TEAM_PROJECT, ref: 'v2.14.0', id: 0 })
  assert.deepEqual(parsePipeTarget('gitlab.example.com/platform/api@main'), { url: '', forge: '', host: GITLAB_HOST, project: TEAM_PROJECT, ref: 'main', id: 0 })
  assert.equal(parsePipeTarget(pullUrl(77)), null)
  assert.equal(parsePipeTarget('just words'), null)
  assert.equal(targetLabel(parsePipeTarget('gitlab.example.com/group/platform/api@v2.14.0')!), 'platform/api v2.14.0')
  assert.equal(targetLabel(parsePipeTarget('https://gitlab.example.com/platform/api/-/pipelines/4512')!), 'platform/api #4512')
})

test('fetching a GitLab host: each project’s default branch and tags, the newest per ref, and a watched PR’s pipeline', async () => {
  const h = await client.fetch({
    forge: 'gl',
    host: GITLAB_HOST,
    me: LOGIN,
    started: [],
    projects: [TEAM_PROJECT, 'infra/terraform', 'gone/project'],
    refs: ['default branch', 'v*'],
    prs: [{ forge: 'gl', host: GITLAB_HOST, project: 'jd/ci-demo', number: 128, url: 'https://gitlab.example.com/jd/ci-demo/-/merge_requests/128', from: ['watched'] }],
  })
  assert.equal(h.ok, true)
  assert.deepEqual(
    h.pipes.map(p => [p.project, p.ref, p.id, p.trigger, p.prRef]),
    [
      [TEAM_PROJECT, 'v2.14.0', 4512, 'tag', ''],
      [TEAM_PROJECT, 'main', 4510, 'push', ''],
      ['infra/terraform', 'main', 77, 'push', ''],
      ['jd/ci-demo', 'refs/merge-requests/128/head', 902, 'mr', '!128'],
    ],
  )
  assert.ok(logged.some(([lvl, m, f]) => lvl === 'warn' && m === 'pipelines part not fetched' && f.project === 'gone/project'))
  assert.ok(logged.some(([lvl, m, f]) => lvl === 'debug' && m === 'pipelines fetched' && f.pipes === 4 && f.gates === 3 && typeof f.ms === 'number'))
})

test('a GitLab refresh keeps a finished or waiting pipeline it had, without reading its jobs again', async () => {
  const q = {
    forge: 'gl' as const,
    host: GITLAB_HOST,
    me: LOGIN,
    started: [],
    projects: [TEAM_PROJECT, 'infra/terraform'],
    refs: ['default branch', 'v*'],
    prs: [{ forge: 'gl' as const, host: GITLAB_HOST, project: 'jd/ci-demo', number: 128, url: 'https://gitlab.example.com/jd/ci-demo/-/merge_requests/128', from: ['watched' as const] }],
  }
  const first = await client.fetch(q)
  const from = calls().length
  const second = await client.fetch(q, first)
  const asked = calls().slice(from).map(c => String(c.at(-1)).split('?')[0])
  const running = first.pipes.filter(p => p.state === 'running').map(p => p.id)
  assert.deepEqual(running, [4510])
  assert.deepEqual(asked.filter(p => p.endsWith('/jobs')), ['projects/platform%2Fapi/pipelines/4510/jobs'])
  assert.ok(!asked.includes('projects/jd%2Fci-demo/pipelines/902'))
  const shown = (pipes: Pipe[]) => pipes.map(p => ({ ...p, at: p.state === 'running' ? 0 : p.at }))
  assert.deepEqual(shown(second.pipes), shown(first.pipes))
})

test('a waiting pipeline whose updated_at moved is read again: one played gate can stop at the next, manual again', async () => {
  const q = { forge: 'gl' as const, host: GITLAB_HOST, me: LOGIN, started: [], projects: [TEAM_PROJECT], refs: ['default branch', 'v*'], prs: [] }
  const first = await client.fetch(q)
  const manual = first.pipes.find(p => p.state === 'manual')
  assert.ok(manual)
  const from = calls().length
  await client.fetch(q, { ...first, pipes: first.pipes.map(p => (p.id === manual.id ? { ...p, updated: '2026-11-20T09:00:00Z' } : p)) })
  const asked = calls().slice(from).map(c => String(c.at(-1)).split('?')[0])
  assert.ok(asked.includes(`projects/platform%2Fapi/pipelines/${manual.id}/jobs`), 'its jobs again')
})

test('a pipeline GitLab is canceling has its jobs read again, since they still end one by one', async () => {
  const reads: string[] = []
  const answering: Runner = async ([, ...args]) => {
    const path = String(args.at(-1))
    reads.push(path)
    const raw = { id: 5, ref: 'main', sha: 'a', status: 'canceling', web_url: 'u', updated_at: '2026-11-20T10:00:00Z' }
    const body = /\/jobs\?/.test(path) ? [{ id: 1, name: 'build', stage: 'build', status: 'running' }] : /\/pipelines\?/.test(path) ? [raw] : { default_branch: 'main' }
    return { ok: true, out: JSON.stringify(body), err: '', exit: 0 }
  }
  const c = pipelinesClient({ run: answering, log: { debug() {}, info() {}, warn() {}, error() {} } })
  const q = { forge: 'gl' as const, host: GITLAB_HOST, me: LOGIN, started: [], projects: [TEAM_PROJECT], refs: ['default branch'], prs: [] }
  const first = await c.fetch(q)
  assert.equal(first.pipes[0].state, 'canceled')
  await c.fetch(q, first)
  assert.equal(reads.filter(p => /\/jobs\?/.test(p)).length, 2)
})

test("a project that fails to read keeps the pipelines it had, so a gate waiting there doesn't vanish", async () => {
  const q = { forge: 'gl' as const, host: GITLAB_HOST, me: LOGIN, started: [], projects: [TEAM_PROJECT, 'gone/project'], refs: ['default branch', 'v*'], prs: [] }
  const first = await client.fetch(q)
  const waiting = { ...first.pipes[0], project: 'gone/project', id: 9, pr: '' }
  const second = await client.fetch(q, { ...first, pipes: [...first.pipes, waiting] })
  assert.ok(second.ok && second.missed?.includes('gone/project'))
  assert.deepEqual(
    second.pipes.filter(p => p.project === 'gone/project').map(p => p.id),
    [9],
  )
})

test('fetching a GitHub host: runs per ref and workflow, and a watched PR’s runs by its head commit', async () => {
  const h = await client.fetch({
    forge: 'gh',
    host: 'github.com',
    me: LOGIN,
    started: [],
    projects: ['jd/dot-demo'],
    refs: ['default branch'],
    prs: [{ forge: 'gh', host: 'github.com', project: PROJECT, number: 77, url: pullUrl(77), from: ['watched'] }],
  })
  assert.deepEqual(
    h.pipes.map(p => [p.project, p.id, p.state, p.gates.length]),
    [
      ['jd/dot-demo', 501, 'failed', 0],
      [PROJECT, 601, 'manual', 1],
    ],
  )
  assert.ok(calls().some(c => c.join(' ') === 'gh api --hostname github.com repos/jd/gizmo/actions/runs/601/pending_deployments'))
})

test('a host whose CLI isn’t logged in fails as a whole, keeping nothing', async () => {
  const q = { forge: 'gl' as const, host: GITLAB_HOST, me: LOGIN, started: [], projects: [TEAM_PROJECT], refs: ['v*'], prs: [] }
  const before = await client.fetch(q)
  assert.ok(before.pipes.length, 'it had pipelines while logged in')
  process.env.FAKE_FORGE_DOWN = 'glab'
  try {
    const h = await client.fetch(q, before)
    assert.equal(h.ok, false)
    assert.equal(!h.ok && h.why, 'auth')
    assert.deepEqual(h.pipes, [])
  } finally {
    delete process.env.FAKE_FORGE_DOWN
  }
})

const pipeOf = async (forge: 'gl' | 'gh'): Promise<Pipe> => {
  const h =
    forge === 'gl'
      ? await client.fetch({ forge: 'gl', host: GITLAB_HOST, me: LOGIN, started: [], projects: [TEAM_PROJECT], refs: ['v*'], prs: [] })
      : await client.fetch({ forge: 'gh', host: 'github.com', me: LOGIN, started: [], projects: [], refs: [], prs: [{ forge: 'gh', host: 'github.com', project: PROJECT, number: 77, url: pullUrl(77), from: ['watched'] }] })
  return h.pipes[0]
}

test('y on a GitLab manual job reads it again, then plays it', async () => {
  const pipe = await pipeOf('gl')
  const r = await client.run(pipe, pipe.gates[0])
  assert.deepEqual(r, { ok: true })
  const last = calls().slice(-2)
  assert.deepEqual(last[0], ['glab', 'api', '--hostname', GITLAB_HOST, 'projects/platform%2Fapi/jobs/9001'])
  assert.deepEqual(last[1], ['glab', 'api', '--hostname', GITLAB_HOST, '-X', 'POST', 'projects/platform%2Fapi/jobs/9001/play'])
  assert.ok(logged.some(([lvl, m, f]) => lvl === 'info' && m === 'gate ran' && f.id === '9001' && f.pipeline === 4512))
})

test('y on a job that ran since it was shown is refused, and plays nothing', async () => {
  const pipe = await pipeOf('gl')
  const before = calls().length
  const r = await client.run(pipe, pipe.gates[1])
  assert.deepEqual(r, { ok: false, why: 'changed', err: 'running' })
  assert.equal(
    calls()
      .slice(before)
      .some(c => c.includes('-X')),
    false,
  )
  const moved = await client.run(pipe, { ...pipe.gates[0], sha: 'feedface' })
  assert.equal(moved.ok, false)
})

test('y on a GitHub deployment checks the run still waits on it, then approves it', async () => {
  const pipe = await pipeOf('gh')
  assert.deepEqual(await client.run(pipe, pipe.gates[0]), { ok: true })
  assert.deepEqual(calls().at(-1), [
    'gh',
    'api',
    '--hostname',
    'github.com',
    '-X',
    'POST',
    '-F',
    'environment_ids[]=31',
    '-f',
    'state=approved',
    '-f',
    'comment=Approved from Dominus',
    'repos/jd/gizmo/actions/runs/601/pending_deployments',
  ])
  assert.deepEqual((await client.run(pipe, { ...pipe.gates[0], id: '99' })).ok, false, 'an environment it no longer waits on')
})

type Answers = Record<string, unknown>
function scripted(answers: Answers) {
  const asked: string[] = []
  const find = (path: string) => Object.entries(answers).find(([k]) => path === k || path.split('?')[0] === k || (k.endsWith('*') && path.startsWith(k.slice(0, -1))))?.[1]
  const c = pipelinesClient({
    run: async args => {
      const path = String(args.at(-1))
      asked.push(path)
      const a = find(path)
      return a === undefined ? { ok: false, out: '', err: 'HTTP 404: Not Found', exit: 1 } : { ok: true, out: JSON.stringify(a), err: '', exit: 0 }
    },
    log,
    now: () => Date.parse('2026-12-19T12:00:00Z'),
  })
  return { c, asked }
}

const glRun = (id: number, ref: string, more: Record<string, unknown> = {}) => ({ id, ref, sha: `s${id}`, status: 'success', source: 'push', web_url: `https://gl.example/acme/api/-/pipelines/${id}`, created_at: '2026-12-19T10:00:00Z', updated_at: '2026-12-19T10:05:00Z', ...more })
const ghRun = (id: number, branch: string, more: Record<string, unknown> = {}) => ({ id, name: 'ci', head_branch: branch, head_sha: `s${id}`, event: 'push', status: 'completed', conclusion: 'success', html_url: `https://github.com/acme/api/actions/runs/${id}`, run_started_at: '2026-12-19T10:00:00Z', updated_at: '2026-12-19T10:05:00Z', actor: { login: 'jo' }, pull_requests: [], ...more })
const seen = (pipes: readonly Pipe[]) => pipes.map(p => [p.id, p.prRef, [...p.from].sort().join(' ')])

const GL_PR = 'https://gl.example/acme/api/-/merge_requests/7'
const GL = {
  'projects/acme%2Fapi/merge_requests/7/pipelines': [glRun(30, 'refs/merge-requests/7/head', { source: 'merge_request_event' })],
  'projects/acme%2Fapi/pipelines/30': glRun(30, 'refs/merge-requests/7/head', { source: 'merge_request_event' }),
  'projects/acme%2Fapi/pipelines': [
    glRun(32, 'main', { source: 'schedule' }),
    glRun(31, 'feat', { user: { username: 'Jo' } }),
    glRun(30, 'refs/merge-requests/7/head', { source: 'merge_request_event' }),
    glRun(29, 'refs/merge-requests/9/head', { source: 'merge_request_event' }),
    glRun(28, 'feat'),
    glRun(27, 'other', { user: { username: 'sam' } }),
  ],
  'projects/acme%2Fapi/pipelines/*': [{ id: 1, name: 'unit', stage: 'test', status: 'success' }],
}
const GH_PR = 'https://github.com/acme/api/pull/7'
const GH = {
  'repos/acme/api/pulls/7': { head: { sha: 's30' } },
  'repos/acme/api/actions/runs?head_sha=*': { workflow_runs: [ghRun(30, 'fix', { event: 'pull_request', pull_requests: [{ number: 7 }] })] },
  'repos/acme/api/actions/runs': {
    workflow_runs: [
      ghRun(32, 'main', { event: 'schedule' }),
      ghRun(31, 'feat', { actor: { login: 'Jo' } }),
      ghRun(30, 'fix', { event: 'pull_request', pull_requests: [{ number: 7 }] }),
      ghRun(29, 'more', { event: 'pull_request', pull_requests: [{ number: 9 }] }),
      ghRun(28, 'feat'),
      ghRun(27, 'other', { triggering_actor: { login: 'sam' } }),
    ],
  },
  'repos/acme/api/actions/runs/*': { jobs: [{ id: 1, name: 'unit', status: 'completed', conclusion: 'success' }] },
}
const ASKS = {
  gl: { answers: GL, q: { forge: 'gl' as const, host: 'gl.example', me: 'jo', projects: [], refs: [], started: ['acme/api'], prs: [{ forge: 'gl' as const, host: 'gl.example', project: 'acme/api', number: 7, url: GL_PR, from: ['review' as const] }] } },
  gh: { answers: GH, q: { forge: 'gh' as const, host: 'github.com', me: 'jo', projects: [], refs: [], started: ['acme/api'], prs: [{ forge: 'gh' as const, host: 'github.com', project: 'acme/api', number: 7, url: GH_PR, from: ['review' as const] }] } },
}

test('a PR whose head commit is known has its runs read with one call, and its rerun still shows', async () => {
  const { q } = ASKS.gh
  const prOnly = { ...q, started: [] }
  const plain = scripted(GH)
  const first = await plain.c.fetch(prOnly)
  const known = { ...prOnly, prs: prOnly.prs.map(p => ({ ...p, sha: 's30' })) }
  const { c, asked } = scripted(GH)
  const again = await c.fetch(known, first)
  assert.deepEqual(seen(again.pipes), seen(first.pipes))
  assert.deepEqual(asked, ['repos/acme/api/actions/runs?head_sha=s30&per_page=10'])
  assert.equal((await plain.c.fetch(prOnly, first), plain.asked.length), 5, 'with no head commit it is asked for, as before: 2 calls and the jobs, then 2')
  const rerun = ghRun(30, 'fix', { event: 'pull_request', status: 'in_progress', conclusion: null, updated_at: '2026-12-19T11:00:00Z' })
  const running = await scripted({ ...GH, 'repos/acme/api/actions/runs?head_sha=*': { workflow_runs: [rerun] } }).c.fetch(known, first)
  assert.deepEqual(running.pipes.map(p => p.state), ['running'])
})

for (const forge of ['gl', 'gh'] as const) {
  const { answers, q } = ASKS[forge]
  const mark = forge === 'gl' ? '!' : '#'

  test(`${forge}: the ones you started and a PR’s, each listed once with every reason, not a schedule’s or another user’s`, async () => {
    const { c, asked } = scripted(answers)
    const h = await c.fetch(q)
    assert.ok(h.ok)
    assert.equal(h.missed, undefined)
    assert.deepEqual(seen(h.pipes), [
      [30, `${mark}7`, 'review started'],
      [31, '', 'started'],
      [29, `${mark}9`, 'started'],
    ])
    assert.equal(h.pipes[2].pr, forge === 'gl' ? GL_PR.replace('/7', '/9') : GH_PR.replace('/7', '/9'))
    assert.equal(asked.filter(p => p.split('?')[0].endsWith('/30/jobs')).length, 1, 'its jobs are read once')
    assert.ok(asked.some(p => (forge === 'gl' ? /username=jo&updated_after=2026-12-12/ : /actor=jo&created=.*2026-12-12/).test(p)))
  })

  test(`${forge}: a refresh reads no jobs of a finished one again`, async () => {
    const { c, asked } = scripted(answers)
    const first = await c.fetch(q)
    const from = asked.length
    const second = await c.fetch(q, first)
    assert.deepEqual(asked.slice(from).filter(p => p.includes('/jobs')), [])
    assert.deepEqual(second.pipes, first.pipes)
  })

  test(`${forge}: when one kind can’t be read, what it had stays and the other kind still shows`, async () => {
    const before = await scripted(answers).c.fetch(q)
    const broken = Object.fromEntries(Object.entries(answers).filter(([k]) => !/merge_requests\/7|pulls\/7/.test(k)))
    const h = await scripted(broken).c.fetch(q, before)
    assert.ok(h.ok)
    assert.deepEqual(h.missed, ['acme/api'])
    assert.deepEqual(seen(h.pipes), seen(before.pipes))
    const alone = await scripted({}).c.fetch({ ...q, prs: [] }, before)
    assert.deepEqual(seen(alone.pipes), before.pipes.map(p => [p.id, p.prRef, 'started']))
  })
}

const foundOf = (id: number, more: Partial<Found> = {}): Found => ({ project: 'x/y', id, from: ['started'], raw: { id }, pr: 'https://h/pr/1', prRef: '#1', isTag: false, isBrief: false, ...more })

test('a PR shows only its newest pipeline, with every reason it is listed for; others stay as they are', () => {
  const all = [foundOf(3), foundOf(5, { from: ['mine'] }), foundOf(4), foundOf(2, { pr: '', prRef: '' }), foundOf(1, { pr: 'https://h/pr/2' })]
  assert.deepEqual(newestPerPr(all, 'gl').map(f => [f.id, f.from]), [[5, ['mine', 'started']], [2, ['started']], [1, ['started']]])
})

test('on GitHub a PR keeps one run per workflow, of its newest commit', () => {
  const ran = (id: number, name: string, head_sha: string) => foundOf(id, { raw: { id, name, head_sha } })
  const all = [ran(9, 'CI', 'bbb'), ran(8, 'Lint', 'bbb'), ran(7, 'CI', 'bbb'), ran(6, 'Docs', 'aaa')]
  assert.deepEqual(newestPerPr(all, 'gh').map(f => f.id), [9, 8])
})

test('a push pipeline on an open PR’s branch counts as that PR’s, but not a branch or tag you list', () => {
  const open = new Map([[branchKey('x/y', 'feature'), { project: 'x/y', branch: 'feature', url: 'https://h/pr/1', prRef: '!1' }]])
  const on = (more: Partial<Found>) => onOpenPr(foundOf(1, { pr: '', prRef: '', raw: { id: 1, ref: 'feature' }, ...more }), open).prRef
  assert.deepEqual([on({}), on({ from: ['branches'] }), on({ isTag: true }), on({ raw: { id: 1, ref: 'main' } })], ['!1', '', '', ''])
})

test('a status, trigger or conclusion named like something every object has is an unknown one', () => {
  for (const word of ['constructor', '__proto__', 'toString']) {
    const gl = gitlabPipe({ id: 1, status: word, source: word, web_url: 'u' }, [{ id: 1, name: 'a', stage: 's', status: word }], 'h', 'a/b')
    assert.deepEqual([gl?.state, gl?.trigger, gl?.stages[0]?.state], ['pending', 'other', 'waiting'])
    const gh = githubPipe({ id: 1, status: 'completed', conclusion: word, event: word, html_url: 'u' }, { jobs: [{ id: 1, name: 'a', status: 'completed', conclusion: word }] }, [], 'h', 'a/b')
    assert.equal(gh?.trigger, 'other')
    assert.equal(gh?.stages[0]?.state, 'failed')
  }
})

test('a pipeline target whose project leads elsewhere is refused', () => {
  for (const text of ['https://gitlab.com/a/b%2F..%2Fc/-/pipelines/1', 'https://github.com/a/../actions/runs/1', 'gitlab.com/a/../b@main']) assert.equal(parsePipeTarget(text), null, text)
})

test('a pipeline target whose number is too big to hold exactly is refused', () => {
  for (const n of ['9007199254740993', '9'.repeat(400)]) for (const url of [`https://github.com/jd/gizmo/actions/runs/${n}`, `https://gitlab.example.com/platform/api/-/pipelines/${n}`]) assert.equal(parsePipeTarget(url), null, url)
})
