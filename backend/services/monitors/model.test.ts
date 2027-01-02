import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'
import { CLONE_URL, GITLAB_HOST, LOGIN, PROJECT, pullUrl, REPO_NAME, TEAM_PROJECT } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'
process.env.AGENT_HUB_PROMPTS = '/nonexistent/agent-hub/prompts'
process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'monitors-model-'))

const { monitors } = await import('./model.ts')
const { MOST_PRS, pipeQueries, readCache } = await import('./cache.ts')
const { runRows } = await import('./rows.ts')
const { disarm } = await import('./attach.ts')
const { load } = await import('../../settings/settings.ts')
const { starter } = await import('../../agents/start.ts')
const { logger } = await import('../../core/log.ts')
const SHARED = (await import('../../agents/shared-settings.ts')).monitorSettings(false, { DOMINUS_ROLE: 'monitor' })
const { GENERAL } = await import('../../core/prompts/shared.ts')
const { systemPrompt } = await import('../../settings/prompts.ts')
const SYSTEM = ['--append-system-prompt', systemPrompt([GENERAL])]
type BgSpawn = import('../../agents/launch.ts').BgSpawn
type MonitorsWorld = import('./monitors-world.ts').MonitorsWorld
type HostResult = import('../../clients/forge/prs.ts').HostResult
type Pr = import('../../clients/forge/prs.ts').Pr
type Pipe = import('../../clients/forge/pipelines.ts').Pipe
type PipeJob = import('../../clients/forge/pipe-jobs.ts').PipeJob
type Agent = import('../../agents/classify.ts').Agent
type Settings = import('../../settings/catalog.ts').Settings

const NOW = Date.UTC(2026, 10, 11, 12)
const PR: Pr = {
  forge: 'gh',
  host: 'github.com',
  repo: PROJECT,
  number: 77,
  url: pullUrl(77),
  title: 'Retry the sync job',
  draft: false,
  author: LOGIN,
  head: 'jd/sync-retry',
  base: 'main',
  createdAt: NOW,
  pipeline: { state: 'passed', job: '', done: 1, total: 1 },
  reviews: { approvedBy: [], required: 0, changes: false, waiting: false, threads: 0, reviewers: [] },
  branch: { state: 'ok', behind: 0 },
  mine: true,
  review: false,
  asked: false,
}
const OTHER: Pr = { ...PR, repo: 'jd/elsewhere', number: 5, url: 'https://github.com/jd/elsewhere/pull/5' }
const host = (prs: Pr[], more: Partial<HostResult> = {}): HostResult => ({ forge: 'gh', host: 'github.com', me: LOGIN, at: NOW, ms: 5, prs, ok: true, ...more }) as HostResult

const AGENT = {
  id: 's1',
  pid: 900,
  kind: 'bg',
  title: 'monitor #77',
  repo: REPO_NAME,
  cwd: '/p/gizmo',
  model: 'claude-sonnet-5-5',
  prompt: '',
  pane: null,
  jobId: 'j1',
  monitors: [{ key: 's1:t1', task: 't1', description: 'PR #77', kind: 'pr-babysit', command: 'python3 watch_pr.py https://github.com/jd/gizmo/pull/77', state: 'watching', busy: false, event: null, startedAt: NOW, ended: null, history: [] }],
} as unknown as Agent

const PIPE: Pipe = {
  forge: 'gl',
  host: GITLAB_HOST,
  project: TEAM_PROJECT,
  id: 4512,
  name: '',
  number: 4512,
  url: 'https://gitlab.example.com/platform/api/-/pipelines/4512',
  ref: 'v2.14.0',
  sha: '8c41d2e',
  trigger: 'tag',
  state: 'manual',
  stages: [{ name: 'deploy', state: 'manual', done: 0, total: 1 }],
  gates: [{ id: '9001', kind: 'job', name: 'deploy:prod-1', stage: 'deploy', env: '', sha: '8c41d2e', url: '' }],
  failed: '',
  at: NOW,
  pr: '',
  prRef: '',
  from: ['branches'],
}

const JOB: PipeJob = { id: '9000', name: 'scan', stage: 'scan', state: 'running', isOptional: false, env: '', startedAt: NOW, seconds: 0, url: '', gateKey: '', isProduction: false, steps: [] }

function child(code: number, out = '') {
  const c = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), unref: () => {} })
  setImmediate(() => {
    if (out) c.stdout.emit('data', Buffer.from(out))
    c.emit('close', code)
  })
  return c
}

const starting = (home: string, spawn: BgSpawn) => starter({ spawn, claude: '/bin/claude', log: logger('monitors'), now: () => NOW, home })

function world(dir: string, more: Partial<MonitorsWorld> = {}) {
  const calls: unknown[][] = []
  const settings = { ...load(), 'monitors.githubHosts': ['github.com'], 'monitors.gitlabHosts': [] } as Settings
  const w: MonitorsWorld = {
    forge: { fetch: async (forge, h) => (calls.push(['fetch', forge, h]), host([PR, OTHER])) },
    start: starting(dir, ((cmd: string, args: readonly string[], opts: { cwd?: string }) => (calls.push(['spawn', cmd, args, opts.cwd]), child(0, 'started job 1'))) as unknown as BgSpawn),
    settings: () => settings,
    plugin: () => true,
    pipelines: {
      fetch: async q => (calls.push(['pipes', q.forge, q.host, q.projects, q.prs.map(p => p.url), q.started]), { forge: q.forge, host: q.host, at: NOW, ms: 1, pipes: [], ok: true }),
      run: async (pipe, gate) => (calls.push(['gate', pipe.id, gate.id]), { ok: true }),
    },
    jobs: {
      read: async pipe => (calls.push(['jobs', pipe.id]), { pipe: { ...pipe, state: 'running' }, jobs: [JOB], isLive: true }),
      log: async (pipe, job) => (calls.push(['log', pipe.id, job.id]), { lines: [], isCut: false }),
      cancel: async (pipe, job) => void calls.push(['cancel', pipe.id, job?.id ?? '']),
      retryAll: async pipe => void calls.push(['retryAll', pipe.id]),
    },
    cacheFile: join(dir, 'cache.json'),
    attachedFile: join(dir, 'attached.json'),
    reviewAgentsFile: join(dir, 'review-agents.json'),
    run: async args => (calls.push(['run', ...args]), { ok: true, out: '', err: '', exit: 0 }),
    known: () => [],
    home: dir,
    now: () => NOW,
    ...more,
  }
  return { w, calls, settings }
}

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'monitors-model-'))
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) }
}

const OPTIONS = { watch: { pipeline: true, comments: true, rebase: true, ping: true }, until: 'merged' as const, model: 'sonnet', effort: 'medium', brief: '' }
const turn = () => new Promise(r => setImmediate(r))

test('it opens with the cache, kept to the hosts Settings lists, then refreshes and writes it back', async () => {
  const { dir, done } = fresh()
  try {
    writeFileSync(join(dir, 'cache.json'), JSON.stringify({ v: 1, prs: [host([PR]), host([], { host: 'gone.example' })] }))
    const { w, calls, settings } = world(dir)
    const m = monitors(w, () => [AGENT], () => [])
    assert.deepEqual(
      m.data.hosts.map(h => h.host),
      ['github.com'],
    )
    await m.refresh()
    assert.deepEqual(calls.filter(c => c[0] === 'fetch'), [['fetch', 'gh', 'github.com']])
    const both = [PROJECT, 'jd/elsewhere']
    assert.deepEqual(calls.filter(c => c[0] === 'pipes'), [['pipes', 'gh', 'github.com', [], [PR.url, OTHER.url], both]], 'your PRs, those you review and those you started by default')
    assert.equal(m.arePipesBehind(), false)
    Object.assign(settings, { 'monitors.pipelines.show': ['watched', 'branches'] })
    assert.equal(m.arePipesBehind(), true, 'a kind just turned on was never read')
    await m.refreshPipes()
    assert.deepEqual(calls.filter(c => c[0] === 'pipes').at(-1), ['pipes', 'gh', 'github.com', both, [PR.url], []])
    assert.equal(m.arePipesBehind(), false)
    Object.assign(settings, { 'monitors.pipelines.show': ['watched'] })
    assert.equal(m.arePipesBehind(), false, 'turning one off reads nothing')
    assert.equal(m.data.hosts[0].prs.length, 2)
    assert.equal(m.data.refreshing, false)
    assert.equal(readCache(join(dir, 'cache.json')).prs[0].prs.length, 2)
    assert.equal(readCache(join(dir, 'cache.json')).pipes.hosts.length, 1, 'the pipelines are written beside the PRs')
    assert.deepEqual(readCache(join(dir, 'nothing.json')), { prs: [], pipes: { hosts: [], sources: [], skipped: {}, dismissed: [] } })
  } finally {
    done()
  }
})

test('starting PRs runs claude --bg in each one’s clone with the options in its prompt, records them, and says which it couldn’t', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls } = world(dir)
    const m = monitors(w, () => [], () => [])
    m.data.checkouts = new Map([['github.com/jd/gizmo', '/p/gizmo']])
    const r = await m.startPrs([PR, OTHER], OPTIONS)
    const spawned = calls.filter(c => c[0] === 'spawn')
    assert.equal(spawned.length, 1, 'the PR with no clone isn’t started')
    assert.deepEqual(spawned[0], [
      'spawn',
      '/bin/claude',
      ['--bg', '--name', 'monitor #77', '--model', 'sonnet', '--permission-mode', 'auto', '--effort', 'medium', ...SYSTEM, '--settings', SHARED, '/dominus:pr-babysit https://github.com/jd/gizmo/pull/77 Attach options: watch pipeline, comments, rebase; ping on every comment; until merged or closed.'],
      '/p/gizmo',
    ])
    const record = JSON.parse(readFileSync(join(dir, 'attached.json'), 'utf8'))
    assert.deepEqual(Object.keys(record), [pullUrl(77)])
    assert.equal(record[pullUrl(77)].watch.ping, true)
    assert.deepEqual([r.isOk, r.tone], [true, 'bad'], 'one started, one not')
    assert.match(r.message, /Started a monitor on #77.*Couldn’t start jd\/elsewhere #5: no clone of jd\/elsewhere/)
  } finally {
    done()
  }
})

test('a PR monitor is told the session that opened its PR on the line after the options', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls } = world(dir)
    const asked: string[] = []
    const m = monitors(w, () => [], () => [], async url => (asked.push(url), 'Opened by: session "Fix" (s1), transcript /t/s1.jsonl.'))
    m.data.checkouts = new Map([['github.com/jd/gizmo', '/p/gizmo']])
    await m.startPrs([PR], OPTIONS)
    const argv = calls.find(c => c[0] === 'spawn')?.[2] as string[]
    assert.deepEqual(asked, [pullUrl(77)])
    assert.equal(argv.at(-1), '/dominus:pr-babysit https://github.com/jd/gizmo/pull/77 Attach options: watch pipeline, comments, rebase; ping on every comment; until merged or closed.\nOpened by: session "Fix" (s1), transcript /t/s1.jsonl.')
  } finally {
    done()
  }
})

test('a PR asked for again while it starts starts no second one', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls } = world(dir)
    const m = monitors(w, () => [], () => [])
    m.data.checkouts = new Map([['github.com/jd/gizmo', '/p/gizmo']])
    const [, again] = await Promise.all([m.startPrs([PR], OPTIONS), m.startPrs([PR], OPTIONS)])
    assert.equal(calls.filter(c => c[0] === 'spawn').length, 1)
    assert.deepEqual([again.isOk, again.tone], [true, 'info'])
  } finally {
    done()
  }
})

test('a claude that fails to start says why, and nothing is recorded', async () => {
  const { dir, done } = fresh()
  try {
    const { w } = world(dir, { start: starting(dir, (() => child(1, 'Error: not logged in\n')) as unknown as BgSpawn) })
    const m = monitors(w, () => [], () => [])
    m.data.checkouts = new Map([['github.com/jd/gizmo', '/p/gizmo']])
    const r = await m.startPrs([PR], OPTIONS)
    assert.equal(r.isOk, false)
    assert.match(r.message, /Couldn’t start jd\/gizmo #77: Error: not logged in/)
    assert.deepEqual(m.data.attached, {})
  } finally {
    done()
  }
})

test('without the dominus plugin no monitor is started, and it says to install it', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls } = world(dir, { plugin: () => false })
    const m = monitors(w, () => [], () => [])
    m.data.checkouts = new Map([['github.com/jd/gizmo', '/p/gizmo']])
    assert.match((await m.startPrs([PR], OPTIONS)).message, /Couldn’t start jd\/gizmo #77: the dominus Claude Code plugin isn’t installed: run ~\/\.local\/share\/dominus\/current\/install\.sh/)
    assert.match((await m.watchPipe(PIPE.url)).message, /plugin isn’t installed/)
    assert.equal(calls.filter(c => c[0] === 'spawn').length, 0)
  } finally {
    done()
  }
})

test('the pipelines to fetch: only the kinds Settings shows, a PR once with each of its reasons', () => {
  const running = runRows([AGENT], [], '', [])
  const v = { 'monitors.github': true, 'monitors.githubHosts': ['github.com'], 'monitors.gitlab': true, 'monitors.gitlabHosts': [GITLAB_HOST], 'monitors.pipelines.projects': [], 'monitors.pipelines.refs': ['default branch', 'v*'], 'monitors.pipelines.show': ['mine', 'review', 'started', 'watched', 'branches'] }
  const theirs = { ...OTHER, mine: false, review: true }
  const source = (pr: Pr, from: string[]) => ({ forge: 'gh', host: 'github.com', project: pr.repo, number: pr.number, url: pr.url, from })
  const ask = (show: string[], more = {}) => pipeQueries({ ...v, 'monitors.pipelines.show': show, ...more }, [host([PR, theirs])], running, ['github.com/jd/cloned', 'gitlab.example.com/x/y'])
  assert.deepEqual(ask(v['monitors.pipelines.show']), [
    {
      forge: 'gh',
      host: 'github.com',
      me: LOGIN,
      projects: [PROJECT, 'jd/elsewhere'],
      refs: ['default branch', 'v*'],
      prs: [source(PR, ['watched', 'mine']), source(theirs, ['review'])],
      started: [PROJECT, 'jd/cloned'],
      open: [PR, theirs].map(pr => ({ project: pr.repo, branch: pr.head, url: pr.url, prRef: `#${pr.number}` })),
    },
  ])
  const kinds = (show: string[]) => ask(show).map(q => [q.projects.length, q.prs.map(p => p.number), q.started.length])
  assert.deepEqual(kinds(['mine']), [[0, [77], 0]])
  assert.deepEqual(kinds(['review']), [[0, [5], 0]])
  assert.deepEqual(kinds(['watched']), [[0, [77], 0]])
  assert.deepEqual(kinds(['started']), [[0, [], 2]])
  assert.deepEqual(kinds(['branches']), [[2, [], 0]])
  assert.deepEqual(kinds([]), [])
  const named = { ...v, 'monitors.pipelines.show': ['branches'], 'monitors.pipelines.projects': ['gitlab.example.com/platform/api', 'github.com/jd/dot-demo'] }
  assert.deepEqual(
    pipeQueries(named, [], running).map(q => [q.host, q.projects, q.prs.length]),
    [
      ['github.com', ['jd/dot-demo'], 0],
      [GITLAB_HOST, [TEAM_PROJECT], 0],
    ],
  )
  assert.deepEqual(pipeQueries({ ...named, 'monitors.gitlab': false }, [], running).map(q => q.host), ['github.com'])
})

test('a PR’s head commit goes with the pipelines to fetch only when its host was just read', () => {
  const v = { 'monitors.github': true, 'monitors.githubHosts': ['github.com'], 'monitors.gitlab': false, 'monitors.gitlabHosts': [], 'monitors.pipelines.projects': [], 'monitors.pipelines.refs': [], 'monitors.pipelines.show': ['mine', 'watched'] }
  const heads = (h: HostResult, now: number) => pipeQueries(v, [h], runRows([AGENT], [], '', []), [], now).flatMap(q => q.prs.map(p => p.sha))
  const pushed = [{ ...PR, sha: 'abc' }]
  assert.deepEqual(heads(host(pushed), NOW + 1000), ['abc'])
  assert.deepEqual(heads(host(pushed), NOW + 30_000), [undefined], 'it may have been pushed to since')
  assert.deepEqual(heads(host(pushed, { ms: 29_500 }), NOW + 1000), [undefined], 'its age counts from when the read began')
  assert.deepEqual(heads(host(pushed, { ok: false, why: 'failed', err: 'x' } as Partial<HostResult>), NOW + 1000), [undefined])
  assert.deepEqual(heads(host([{ ...PR, sha: '' }]), NOW + 1000), [undefined])
})

test('a PR past the most read is left out, the newest first', () => {
  const v = { 'monitors.github': true, 'monitors.githubHosts': ['github.com'], 'monitors.gitlab': false, 'monitors.gitlabHosts': [], 'monitors.pipelines.projects': [], 'monitors.pipelines.refs': [], 'monitors.pipelines.show': ['mine'] }
  const many = Array.from({ length: MOST_PRS + 5 }, (_, i) => ({ ...PR, number: i + 1, url: `https://github.com/jd/gizmo/pull/${i + 1}`, createdAt: NOW + i }))
  const [q] = pipeQueries(v, [host(many)], [])
  assert.deepEqual([q.prs.length, q.prs[0].number], [MOST_PRS, MOST_PRS + 5])
})

test('a cache from before the kinds reads its pipelines as a watched PR’s or a branch’s, and asks for a read', () => {
  const { dir, done } = fresh()
  try {
    const { from: _, ...old } = PIPE
    writeFileSync(join(dir, 'cache.json'), JSON.stringify({ v: 1, prs: [host([PR])], pipelines: { hosts: [{ forge: 'gh', host: 'github.com', at: NOW, ms: 1, pipes: [old, { ...old, pr: PR.url }], ok: true }] } }))
    const m = monitors(world(dir).w, () => [], () => [])
    assert.deepEqual(m.data.pipes.hosts[0].pipes.map(p => p.from), [['branches'], ['watched']])
    assert.equal(m.arePipesBehind(), true)
  } finally {
    done()
  }
})

test('a gate runs through the client, says so, and the pipelines are fetched again', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls } = world(dir)
    const m = monitors(w, () => [], () => [])
    m.data.hosts = [host([PR])]
    assert.deepEqual(await m.runGate(PIPE, PIPE.gates[0]), { isOk: true, tone: 'ok', message: 'Ran deploy:prod-1 on v2.14.0' })
    assert.deepEqual(
      calls.filter(c => c[0] === 'gate' || c[0] === 'pipes').map(c => c[0]),
      ['gate', 'pipes'],
    )
    const refused = world(dir, { pipelines: { fetch: w.pipelines.fetch, run: async () => ({ ok: false, why: 'changed', err: 'running' }) } })
    const r = await monitors(refused.w, () => [], () => []).runGate(PIPE, PIPE.gates[0])
    assert.equal(r.tone, 'warn')
    assert.match(r.message, /deploy:prod-1 changed since it was shown \(running\), so it didn’t run/)
  } finally {
    done()
  }
})

test('reading a pipeline’s jobs updates it in the list once, and shares a read already under way', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls } = world(dir)
    const m = monitors(w, () => [], () => [])
    m.data.pipes.hosts = [{ forge: 'gl', host: PIPE.host, at: NOW, ms: 1, pipes: [PIPE], ok: true }]
    const [a, b] = await Promise.all([m.jobsOf(PIPE), m.jobsOf(PIPE)])
    assert.equal(a, b)
    assert.equal(calls.filter(c => c[0] === 'jobs').length, 1)
    assert.deepEqual([m.data.pipes.hosts[0].pipes[0].state, m.data.pipes.rev], ['running', 1])
    await m.jobsOf(m.data.pipes.hosts[0].pipes[0])
    assert.equal(m.data.pipes.rev, 1, 'nothing changed')
    assert.equal(await m.lastJobsOf(PIPE).then(r => r.jobs[0].id), '9000')
    assert.equal(calls.filter(c => c[0] === 'jobs').length, 2, 'the log asks for no new read')
  } finally {
    done()
  }
})

test('canceling a job or the pipeline says what it did, or why it could not, and reads it again', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls } = world(dir)
    const m = monitors(w, () => [], () => [])
    assert.deepEqual(await m.cancelJob(PIPE, JOB), { isOk: true, tone: 'ok', message: 'Canceled scan' })
    assert.equal((await m.cancelJob(PIPE)).message, 'Canceled the pipeline on v2.14.0')
    assert.equal((await m.retryAll(PIPE)).message, 'Retried the failed jobs on v2.14.0')
    assert.deepEqual(calls.map(c => c[0]), ['cancel', 'jobs', 'cancel', 'jobs', 'retryAll', 'jobs'])
    const down = world(dir, { jobs: { ...w.jobs, cancel: () => Promise.reject(new Error('HTTP 403')) } })
    assert.deepEqual(await monitors(down.w, () => [], () => []).cancelJob(PIPE, JOB), { isOk: false, tone: 'bad', message: 'Couldn’t cancel scan: HTTP 403' })
  } finally {
    done()
  }
})

test('a pipeline’s babysit starts in the background in its clone, with Settings’ pipeline model and effort', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls } = world(dir)
    const m = monitors(w, () => [], () => [])
    m.data.checkouts = new Map([['gitlab.example.com/platform/api', '/p/platform-api']])
    assert.deepEqual(await m.watchPipe(PIPE.url), { isOk: true, tone: 'ok', message: 'Started a pipeline monitor on platform/api #4512; it shows here once it’s watching' })
    assert.deepEqual(calls.filter(c => c[0] === 'spawn').at(-1), [
      'spawn',
      '/bin/claude',
      ['--bg', '--name', 'pipeline platform/api #4512', '--model', 'haiku', '--permission-mode', 'auto', '--effort', 'low', ...SYSTEM, '--settings', SHARED, '/dominus:pr-babysit https://gitlab.example.com/platform/api/-/pipelines/4512\nUntil: finished'],
      '/p/platform-api',
    ])
  } finally {
    done()
  }
})

test('a pipeline-watch asked for again while it starts starts no second one', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls } = world(dir)
    const m = monitors(w, () => [], () => [])
    const [, again] = await Promise.all([m.watchPipe(PIPE.url), m.watchPipe(PIPE.url)])
    assert.equal(calls.filter(c => c[0] === 'spawn').length, 1)
    assert.deepEqual([again.tone, again.message], ['info', 'Starting a monitor…'])
  } finally {
    done()
  }
})

test('skips and dismissals are kept in the cache beside the PRs', () => {
  const { dir, done } = fresh()
  try {
    const { w } = world(dir)
    const m = monitors(w, () => [], () => [])
    m.data.hosts = [host([PR])]
    m.data.pipes.hosts = [{ forge: 'gl', host: GITLAB_HOST, at: NOW, ms: 1, pipes: [PIPE], ok: true }]
    m.data.pipes.skipped = { 'gl:gitlab.example.com:platform/api:4512:job:9001': '9001@8c41d2e' }
    m.dismiss('gl:h:p:1', true)
    const cached = readCache(join(dir, 'cache.json'))
    assert.equal(cached.prs.length, 1, 'saving the pipelines keeps the PRs')
    assert.deepEqual(cached.pipes.skipped, { 'gl:gitlab.example.com:platform/api:4512:job:9001': '9001@8c41d2e' })
    assert.deepEqual(cached.pipes.dismissed, ['gl:h:p:1'])
    m.dismiss('gl:h:p:1', false)
    assert.deepEqual(readCache(join(dir, 'cache.json')).pipes.dismissed, [])
  } finally {
    done()
  }
})

test('a fetch that throws leaves neither list refreshing, so the next refresh still runs', async () => {
  const { dir, done } = fresh()
  try {
    let fail = true
    const { w, calls } = world(dir, {
      forge: {
        fetch: async (forge, h) => {
          calls.push(['fetch', forge, h])
          if (fail) throw new Error('gh crashed')
          return host([PR])
        },
      },
      pipelines: {
        fetch: async () => {
          throw new Error('pipelines crashed')
        },
        run: async () => ({ ok: true }),
      },
    })
    const m = monitors(w, () => [], () => [])
    await assert.rejects(m.refresh(), /gh crashed/)
    assert.equal(m.data.refreshing, false)
    m.data.hosts = [host([PR])]
    await assert.rejects(m.refreshPipes(), /pipelines crashed/)
    assert.equal(m.data.pipes.refreshing, false)
    m.data.hosts = []
    w.pipelines.fetch = async q => ({ forge: q.forge, host: q.host, at: NOW, ms: 1, pipes: [], ok: true })
    fail = false
    await m.refresh()
    assert.equal(calls.filter(c => c[0] === 'fetch').length, 2)
    assert.equal(m.data.hosts[0].prs.length, 1)
  } finally {
    done()
  }
})

test('PRs asked for while a fetch runs get one more fetch once it ends, which every ask waits for', async () => {
  const { dir, done } = fresh()
  try {
    const finish: (() => void)[] = []
    const { w, calls } = world(dir, {
      forge: {
        fetch: (forge, h) =>
          new Promise(resolve => {
            calls.push(['fetch', forge, h])
            finish.push(() => resolve(host([PR])))
          }),
      },
    })
    const m = monitors(w, () => [], () => [])
    const first = m.refresh()
    const second = m.refresh()
    void m.refresh()
    assert.equal(calls.filter(c => c[0] === 'fetch').length, 1)
    finish[0]()
    await first
    await turn()
    assert.equal(calls.filter(c => c[0] === 'fetch').length, 2, 'one more fetch for everything asked meanwhile')
    finish[1]()
    await second
    assert.equal(m.data.refreshing, false)
  } finally {
    done()
  }
})

test('a failed fetch still lets the one asked for meanwhile run', async () => {
  const { dir, done } = fresh()
  try {
    let n = 0
    const { w } = world(dir, {
      pipelines: {
        fetch: async q => {
          n++
          await turn()
          if (n === 1) throw new Error('pipelines crashed')
          return { forge: q.forge, host: q.host, at: NOW, ms: 1, pipes: [], ok: true }
        },
        run: async () => ({ ok: true }),
      },
    })
    const m = monitors(w, () => [], () => [])
    m.data.hosts = [host([PR])]
    const first = m.refreshPipes()
    const second = m.refreshPipes()
    await assert.rejects(first, /pipelines crashed/)
    await second
    assert.equal(n, 2)
  } finally {
    done()
  }
})

const DAY = 24 * 3600 * 1000

function cloneOf(home: string, name: string, remote: string): string {
  const path = join(home, 'projects', name)
  mkdirSync(join(path, '.git'), { recursive: true })
  writeFileSync(join(path, '.git', 'config'), `[remote "origin"]\n\turl = ${remote}\n`)
  return path
}

function autoWorld(dir: string, prs: Pr[], on = true) {
  const made = world(dir, { forge: { fetch: async () => host(prs) } })
  Object.assign(made.settings, { automations: rulesWith({ 'github-opened-me-monitor': { isOn: on } }) })
  return made
}
const spawnedFor = (calls: unknown[][]) => calls.filter(c => c[0] === 'spawn').map(c => (c[2] as string[]).at(-1)!.split(' ')[1])

test('auto-start: a refresh starts a babysit with the attach defaults on each of your PRs with a clone, once', async () => {
  const { dir, done } = fresh()
  try {
    const gizmo = cloneOf(dir, REPO_NAME, CLONE_URL)
    const { w, calls } = autoWorld(dir, [PR, OTHER])
    const m = monitors(w, () => [], () => [])
    assert.deepEqual([m.monitorDue(PR), m.monitorDue({ ...PR, mine: false })], [true, false])
    await m.refresh()
    assert.deepEqual([m.monitorDue(PR), m.monitorDue(OTHER)], [false, false], 'one started, the other can’t start')
    const spawned = calls.filter(c => c[0] === 'spawn')
    assert.equal(spawned.length, 1, 'the PR with no clone isn’t started')
    assert.deepEqual(spawned[0], [
      'spawn',
      '/bin/claude',
      ['--bg', '--name', 'monitor #77', '--model', 'sonnet', '--permission-mode', 'auto', '--effort', 'medium', ...SYSTEM, '--settings', SHARED, '/dominus:pr-babysit https://github.com/jd/gizmo/pull/77 Attach options: watch pipeline, comments, rebase; until merged or closed.'],
      gizmo,
    ])
    assert.deepEqual(Object.keys(m.data.attached), [PR.url])
    assert.deepEqual([...m.data.autoWaits], [[OTHER.url, 'no clone of jd/elsewhere on this machine']])
    await m.refresh()
    assert.equal(calls.filter(c => c[0] === 'spawn').length, 1)
    cloneOf(dir, 'elsewhere', 'https://github.com/jd/elsewhere')
    await m.refresh()
    assert.deepEqual(spawnedFor(calls), [PR.url, OTHER.url])
    assert.equal(m.data.autoWaits.size, 0)
  } finally {
    done()
  }
})

test('auto-start: a monitor stopped right after it started is not started again by itself', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    const { w, calls } = autoWorld(dir, [PR])
    const m = monitors(w, () => [], () => [])
    await m.refresh()
    disarm(m.data, [PR.url], NOW, { warn: () => {} }, NOW, w.attachedFile)
    await m.refresh()
    assert.deepEqual(spawnedFor(calls), [PR.url])
  } finally {
    done()
  }
})

test('auto-start: none for a PR someone else opened, one older than the days, or with the switch off', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    const theirs = { ...PR, number: 78, url: pullUrl(78), author: 'sam', mine: false, review: true }
    const old = { ...PR, number: 79, url: pullUrl(79), createdAt: NOW - 7 * DAY }
    const young = { ...PR, number: 80, url: pullUrl(80), createdAt: NOW - 7 * DAY + 60_000 }
    const { w, calls } = autoWorld(dir, [theirs, old, young])
    await monitors(w, () => [], () => []).refresh()
    assert.deepEqual(spawnedFor(calls), [young.url])

    const off = autoWorld(dir, [PR], false)
    const m = monitors(off.w, () => [], () => [])
    await m.refresh()
    assert.equal(off.calls.filter(c => c[0] === 'spawn').length, 0)
    assert.equal(m.data.autoWaits.size, 0)
  } finally {
    done()
  }
})

test('auto-start: at most five at a time, and PRs with no clone never hold up the rest', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    const at = (repo: string, number: number): Pr => ({ ...PR, repo, number, url: `https://github.com/${repo}/pull/${number}` })
    const noClone = Array.from({ length: 6 }, (_, i) => at('jd/elsewhere', 300 + i))
    const prs = [...noClone, ...Array.from({ length: 7 }, (_, i) => at(PROJECT, 200 + i))]
    const { w, calls } = autoWorld(dir, prs)
    const m = monitors(w, () => [], () => [])
    await m.refresh()
    assert.equal(spawnedFor(calls).length, 5)
    assert.equal(m.data.autoWaits.size, 6)
    await m.refresh()
    assert.equal(new Set(spawnedFor(calls)).size, 7)
  } finally {
    done()
  }
})

test('auto-start: ones that fail to start let the others go first', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    const prs = Array.from({ length: 8 }, (_, i): Pr => ({ ...PR, number: 200 + i, url: `https://github.com/jd/gizmo/pull/${200 + i}` }))
    const { w } = autoWorld(dir, prs)
    const tried: string[] = []
    let now = NOW
    w.now = () => now
    w.start = starting(dir, ((_c: string, args: readonly string[]) => (tried.push(args.at(-1)!.split(' ')[1]), child(1, 'Error: no\n'))) as unknown as BgSpawn)
    const m = monitors(w, () => [], () => [])
    await m.refresh()
    now += 1000
    await m.refresh()
    assert.equal(new Set(tried).size, 8)
  } finally {
    done()
  }
})

test('auto-start: only PRs opened by a name on the list, a bot’s included, and the read asks for them in your repos', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    const bot = { ...PR, number: 90, url: pullUrl(90), author: 'renovate', mine: false, watched: true as const }
    const asked: unknown[] = []
    const made = world(dir, { forge: { fetch: async (_f, _h, _b, watching) => (asked.push(watching), host([PR, bot])) } })
    Object.assign(made.settings, { automations: rulesWith({}, [aRule('github', 'opened', '@renovate[bot]', 'monitor')]) })
    await monitors(made.w, () => [], () => []).refresh()
    assert.deepEqual(spawnedFor(made.calls), [bot.url])
    assert.deepEqual(asked[0], { authors: ['renovate[bot]'], isAnyone: false, repos: [PROJECT] })
  } finally {
    done()
  }
})

test('auto-start: none for a PR a monitor watches or watched, or one started before and stopped', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    const { w, calls } = autoWorld(dir, [PR])
    await monitors(w, () => [AGENT], () => []).refresh()
    const ended = { ...AGENT, monitors: AGENT.monitors.map(x => ({ ...x, state: 'ended', ended: { at: NOW, why: 'stopped' } })) } as unknown as Agent
    await monitors(w, () => [ended], () => []).refresh()
    writeFileSync(w.attachedFile, JSON.stringify({ [PR.url]: { ...OPTIONS, at: NOW - DAY } }))
    await monitors(w, () => [], () => []).refresh()
    assert.equal(calls.filter(c => c[0] === 'spawn').length, 0)
  } finally {
    done()
  }
})

test('auto-start: a claude that fails to start waits with why, and is tried again', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    let n = 0
    const { w } = autoWorld(dir, [PR])
    w.start = starting(dir, (() => (n++, child(1, 'Error: not logged in\n'))) as unknown as BgSpawn)
    const m = monitors(w, () => [], () => [])
    await m.refresh()
    assert.deepEqual([...m.data.autoWaits], [[PR.url, 'Error: not logged in']])
    await m.refresh()
    assert.equal(n, 2)
  } finally {
    done()
  }
})

const settle = async () => {
  for (let i = 0; i < 10; i++) await turn()
}

test('polling: each forge is read once its own interval has passed since it was last read, its PRs only, the other’s hosts kept', async () => {
  const { dir, done } = fresh()
  try {
    let clock = NOW
    const { w, calls, settings } = world(dir, {
      now: () => clock,
      forge: { fetch: async (forge, h) => (calls.push(['fetch', forge, h]), host(forge === 'gh' ? [PR] : [], { forge, host: h })) },
    })
    Object.assign(settings, { 'monitors.gitlab': true, 'monitors.gitlabHosts': ['gl.example'], 'monitors.githubPoll': 60, 'monitors.gitlabPoll': 120 })
    const m = monitors(w, () => [], () => [])
    const fetched = () => calls.filter(c => c[0] === 'fetch').map(c => c[1])
    m.poll()
    await settle()
    assert.deepEqual(fetched(), [])
    clock += 60_000
    m.poll()
    await settle()
    assert.deepEqual(fetched(), ['gh'])
    assert.deepEqual(
      m.data.hosts.map(h => h.host),
      ['github.com'],
    )
    clock += 60_000
    m.poll()
    await settle()
    assert.deepEqual(fetched(), ['gh', 'gh', 'gl'])
    assert.deepEqual(
      m.data.hosts.map(h => h.host),
      ['github.com', 'gl.example'],
    )
    m.poll()
    await settle()
    assert.equal(fetched().length, 3, 'nothing is due again yet')
    assert.equal(calls.filter(c => c[0] === 'pipes').length, 0, 'the pipelines wait for a refresh you ask for')
    clock += 30_000
    await m.refresh()
    clock += 45_000
    m.poll()
    await settle()
    assert.deepEqual(fetched(), ['gh', 'gh', 'gl', 'gh', 'gl'])
    Object.assign(settings, { 'monitors.github': false })
    clock += 600_000
    m.poll()
    await settle()
    assert.deepEqual(fetched(), ['gh', 'gh', 'gl', 'gh', 'gl', 'gl'])
    assert.deepEqual(
      m.data.hosts.map(h => h.host),
      ['gl.example'],
    )
    clock -= 3_600_000
    m.poll()
    await settle()
    assert.equal(fetched().length, 7, 'a clock set back an hour stops no reading')
    assert.equal(m.data.refreshing, false)
  } finally {
    done()
  }
})

test('polling: a forge read now (a PR just opened) starts its babysit, without the pipelines', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    const { w, calls } = autoWorld(dir, [PR])
    const m = monitors(w, () => [], () => [])
    await m.refreshForge('gh')
    assert.deepEqual(spawnedFor(calls), [PR.url])
    assert.equal(calls.filter(c => c[0] === 'pipes').length, 0)
  } finally {
    done()
  }
})

test('polling: a PR that asks you to review gets its reviewer from a poll, with no refresh', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    const theirs = { ...PR, number: 78, url: pullUrl(78), author: 'sam', mine: false, review: true, asked: true }
    const { w, calls, settings } = autoWorld(dir, [theirs], false)
    Object.assign(settings, { automations: rulesWith({ 'github-asked-me-review': { isOn: true } }) })
    let now = NOW
    w.now = () => now
    w.run = async args => (calls.push(['run', ...args]), { ok: true, out: args.includes('remote') ? `origin\t${CLONE_URL} (fetch)` : 'abc123def4567890', err: '', exit: 0 })
    const m = monitors(w, () => [], () => [])
    now += settings['monitors.githubPoll'] * 1000
    m.poll()
    await settle()
    assert.ok(calls.some(c => c[0] === 'run' && c.includes('refs/pull/78/head')))
  } finally {
    done()
  }
})

const OPENED = { forge: PR.forge, host: PR.host, repo: PR.repo, number: PR.number, url: PR.url, openedBy: 'writer' }

test('a PR just opened gets its monitor at once, with no read, and the reads that list it later start no second one', async () => {
  const { dir, done } = fresh()
  try {
    cloneOf(dir, REPO_NAME, CLONE_URL)
    const { w, calls } = autoWorld(dir, [PR])
    const fetch = w.forge.fetch
    w.forge = { fetch: async (...a) => (calls.push(['fetch']), fetch(...a)) }
    const m = monitors(w, () => [], () => [], async (_, openedBy) => `Opened by: ${openedBy}.`)
    await Promise.all([m.startOpened(OPENED), m.startOpened(OPENED)])
    assert.deepEqual(spawnedFor(calls), [PR.url])
    assert.match((calls.find(c => c[0] === 'spawn')![2] as string[]).at(-1)!, /^Opened by: writer\.$/m)
    assert.equal(calls.filter(c => c[0] === 'fetch').length, 0, 'GitHub’s search can leave out a new PR for some seconds, so don’t wait for a list')
    await m.refreshForge('gh')
    assert.deepEqual(spawnedFor(calls), [PR.url])
  } finally {
    done()
  }
})

test('a PR just opened gets no monitor with the rule off, on a host Settings leaves out, or with no clone', async () => {
  const { dir, done } = fresh()
  try {
    const { w, calls, settings } = autoWorld(dir, [], false)
    const m = monitors(w, () => [], () => [])
    await m.startOpened(OPENED)
    assert.deepEqual([spawnedFor(calls), m.data.autoWaits.size], [[], 0])
    Object.assign(settings, { automations: rulesWith({ 'github-opened-me-monitor': { isOn: true } }) })
    await m.startOpened(OPENED)
    assert.deepEqual([spawnedFor(calls), m.data.autoWaits.size], [[], 1])
    cloneOf(dir, REPO_NAME, CLONE_URL)
    await m.startOpened({ ...OPENED, host: 'ghe.example', url: PR.url.replace('github.com', 'ghe.example') })
    assert.deepEqual(spawnedFor(calls), [])
  } finally {
    done()
  }
})

test('a rate-limited host is not read again, for PRs or pipelines, until its limit resets', async () => {
  const { dir, done } = fresh()
  try {
    let t = NOW
    const { w, calls } = world(dir, { now: () => t })
    const m = monitors(w, () => [], () => [])
    m.data.hosts = [{ ...host([PR]), ok: false, why: 'limited', err: 'API rate limit exceeded', until: NOW + 60_000 }]
    await m.refresh()
    assert.equal(calls.filter(c => c[0] === 'fetch').length, 0)
    assert.equal(calls.filter(c => c[0] === 'pipes').length, 0)
    assert.equal(m.data.hosts[0].prs.length, 1)
    t = NOW + 61_000
    await m.refresh()
    assert.equal(calls.filter(c => c[0] === 'fetch').length, 1)
    assert.equal(m.data.hosts[0].ok, true)
  } finally {
    done()
  }
})
