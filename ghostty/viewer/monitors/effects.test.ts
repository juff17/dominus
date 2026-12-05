// Each test hands monitorsEffects a fake world, dominusd's API included, so
// nothing real is fetched, started or stopped.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENT_HUB_SETTINGS = '/nonexistent/agent-hub/settings.json'

const { monitorsEffects } = await import('./effects.ts')
const { onKey, start, setAgents } = await import('./state.ts')
const { keyReader } = await import('./keys.ts')
const { proposalApi } = await import('../../services/remote.test.ts')
const { load } = await import('../../settings/settings.ts')
const { ok } = await import('../../services/result.ts')
type KeysIo = import('./keys.ts').KeysIo
type World = import('./effects.ts').World
type Pr = import('../../services/monitors/forge.ts').Pr
type Pipe = import('../../services/monitors/pipelines.ts').Pipe
type Agent = import('../../agents/classify.ts').Agent
type Settings = import('../../settings/catalog.ts').Settings
type ApprovalsWorld = import('../approvals/effects.ts').ApprovalsWorld
type Proposal = import('../../agents/proposals.ts').Proposal
type ApiReply = import('../../core/api.ts').ApiReply
type SpawnSyncReturns<T> = import('node:child_process').SpawnSyncReturns<T>

const NOW = Date.UTC(2026, 10, 11, 12)
const PR: Pr = {
  forge: 'gh',
  host: 'github.com',
  repo: 'jl/gad',
  number: 77,
  url: 'https://github.com/jl/gad/pull/77',
  title: 'Retry the sync job',
  draft: false,
  author: 'jl',
  head: 'jl/sync-retry',
  base: 'main',
  createdAt: NOW,
  pipeline: { state: 'passed', job: '', done: 1, total: 1 },
  reviews: { approvedBy: [], required: 0, changes: false, waiting: false, threads: 0, reviewers: [] },
  branch: { state: 'ok', behind: 0 },
  mine: true,
  review: false,
}
const OTHER: Pr = { ...PR, repo: 'jl/elsewhere', number: 5, url: 'https://github.com/jl/elsewhere/pull/5' }

const PIPE: Pipe = {
  forge: 'gl',
  host: 'gitlab.example.com',
  project: 'platform/api',
  id: 4512,
  url: 'https://gitlab.example.com/platform/api/-/pipelines/4512',
  ref: 'v2.14.0',
  sha: '8c41d2e',
  trigger: 'tag',
  state: 'manual',
  stages: [{ name: 'deploy', state: 'manual', done: 0, total: 1 }],
  gates: [{ id: '9001', kind: 'job', name: 'deploy:prod-eu', stage: 'deploy', env: '', sha: '8c41d2e', url: '' }],
  failed: '',
  at: NOW,
  pr: '',
  prRef: '',
}
const PIPE_KEY = 'gl:gitlab.example.com:platform/api:4512'
const GATE_KEY = `${PIPE_KEY}:job:9001`

const AGENT = {
  id: 's1',
  pid: 900,
  kind: 'bg',
  title: 'monitor #77',
  repo: 'gad',
  cwd: '/p/gad',
  model: 'claude-sonnet-5-5',
  prompt: '',
  pane: null,
  jobId: 'j1',
  monitors: [{ key: 's1:t1', task: 't1', description: 'PR #77', kind: 'pr-babysit', command: 'python3 watch_pr.py https://github.com/jl/gad/pull/77', state: 'watching', busy: false, event: null, startedAt: NOW, ended: null }],
} as unknown as Agent

// What dominusd answers, as its routes would: `answer` may override any
// route by "METHOD path" (without the query); every call is in `calls`.
type Answer = (body: Record<string, unknown>, q: URLSearchParams) => ApiReply | Promise<ApiReply>
function dominusd(answer: Record<string, Answer> = {}) {
  const calls: { method: string; path: string; query: string; body: Record<string, unknown> }[] = []
  const result = (isOk: boolean, message: string, tone = isOk ? 'ok' : 'bad'): ApiReply => ({ status: 200, body: { isOk, tone, message } })
  const routes: Record<string, Answer> = {
    'GET /v1/prs': () => ({
      status: 200,
      body: {
        hosts: [{ forge: 'gh', host: 'github.com', me: 'jl', at: NOW, ms: 5, isOk: true }],
        isRefreshing: false,
        counts: { mine: 2, reviewer: 0 },
        prs: [
          { ...PR, monitorKey: 's1:t1', clone: '/p/gad' },
          { ...OTHER, monitorKey: null, clone: null },
        ],
      },
    }),
    'GET /v1/pipelines': () => ({
      status: 200,
      body: { hosts: [{ forge: 'gl', host: 'gitlab.example.com', at: NOW, ms: 1, isOk: true }], isRefreshing: false, dismissed: [], pipelines: [{ ...PIPE, key: PIPE_KEY, gates: PIPE.gates.map(g => ({ ...g, key: GATE_KEY })) }] },
    }),
    'POST /v1/monitors/pr': () => result(true, 'Started a monitor on #77'),
    'POST /v1/monitors/pipeline': () => result(true, 'Started a pipeline monitor on platform/api #4512'),
    'POST /v1/monitors/logs': () => result(true, 'Started a log watcher on qa'),
    [`POST /v1/pipelines/${PIPE_KEY}/gates/${GATE_KEY}/run`]: () => result(true, 'Ran deploy:prod-eu on v2.14.0'),
    [`POST /v1/pipelines/${PIPE_KEY}/gates/${GATE_KEY}/skip`]: () => ({ status: 204, body: '' }),
    [`POST /v1/pipelines/${PIPE_KEY}/dismiss`]: () => ({ status: 204, body: '' }),
    [`DELETE /v1/pipelines/${PIPE_KEY}/dismiss`]: () => ({ status: 204, body: '' }),
    'GET /v1/logs/sources': (_, q) => ({
      status: 200,
      body: {
        folder: q.get('folder'),
        sources: [
          { id: 'docker', isAvailable: true, blockedBy: null },
          { id: 'kubernetes', isAvailable: true, blockedBy: null },
          { id: 'elastic', isAvailable: false, blockedBy: 'elastic' },
        ],
      },
    }),
    'POST /v1/monitors/s1:t1/stop': () => result(true, 'Stopped PR #77; monitor #77 keeps running'),
    ...answer,
  }
  const api = {
    ensure: async () => true,
    call: async (method: string, path: string, body?: unknown) => {
      const url = new URL(path, 'http://dominusd')
      const at = decodeURIComponent(url.pathname)
      const b = (body ?? {}) as Record<string, unknown>
      calls.push({ method, path: at, query: url.searchParams.toString(), body: b })
      const route = routes[`${method} ${at}`]
      return route ? route(b, url.searchParams) : { status: 404, body: { title: `no route ${method} ${at}` } }
    },
  }
  return { api, calls }
}

function world(dir: string, more: Partial<World> = {}, answer: Record<string, Answer> = {}) {
  const calls: unknown[][] = []
  const d = dominusd(answer)
  const settings = { ...load(), 'monitors.githubHosts': ['github.com'], 'monitors.gitlabHosts': [] } as Settings
  const w: World = {
    api: d.api,
    tabFolder: async layout => (calls.push(['tabFolder', layout]), dir),
    setFromPrs: async on => (calls.push(['setFromPrs', on]), ok('')),
    dontAskStop: async () => (calls.push(['dontAskStop']), ok('')),
    spawn: ((cmd: string, args: readonly string[], opts: { cwd?: string }) => {
      calls.push(['spawn', cmd, args, opts.cwd])
      return { on: () => {}, unref: () => {} }
    }) as unknown as World['spawn'],
    agents: () => [AGENT],
    agentsFirst: async () => {},
    proposals: () => [],
    proposalsFirst: async () => {},
    proposalsFetch: async () => {},
    proposalsError: () => '',
    approvals: {
      api: proposalApi((verb, id) => (calls.push(['approval', verb, id]), { isOk: true, message: 'Retried' })),
      spawn: (() => ({})) as unknown as ApprovalsWorld['spawn'],
    },
    go: async a => (calls.push(['go', a.id]), { ok: true, message: 'in the hub' }),
    settings: () => settings,
    attachedFile: join(dir, 'attached.json'),
    now: () => NOW,
    ...more,
  }
  const views: string[] = []
  const io = { ...w, draw: () => {}, quit: () => void views.push('quit'), outside: () => ({ status: 0 }) as SpawnSyncReturns<Buffer> }
  return { w, io, calls, views, api: d.calls }
}

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'monitors-fx-'))
  const s = start({ options: { models: ['sonnet'], efforts: ['medium'], model: 'sonnet', effort: 'medium', askStop: true } })
  return { dir, s, done: () => rmSync(dir, { recursive: true, force: true }) }
}

const asked = (api: { method: string; path: string; query: string }[]) => api.map(c => `${c.method} ${c.path}${c.query ? `?${c.query}` : ''}`)

test('it opens with dominusd’s lists, clones and skips as they were, then asks it to fetch the PRs and then the pipelines', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io, api } = world(dir, {}, {
      'GET /v1/pipelines': () => ({
        status: 200,
        body: {
          hosts: [{ forge: 'gl', host: 'gitlab.example.com', at: NOW, ms: 1, isOk: true }],
          isRefreshing: false,
          dismissed: ['gl:h:p:1'],
          pipelines: [{ ...PIPE, key: PIPE_KEY, gates: PIPE.gates.map(g => ({ ...g, key: GATE_KEY, isSkipped: true })) }],
        },
      }),
    })
    const fx = monitorsEffects(s, io)
    await fx.load()
    assert.deepEqual(asked(api), ['GET /v1/prs', 'GET /v1/pipelines'])
    assert.deepEqual(
      s.hosts.map(h => [h.host, h.me, h.ok, h.prs.map(p => p.number)]),
      [['github.com', 'jl', true, [77, 5]]],
    )
    assert.deepEqual('monitorKey' in s.hosts[0].prs[0], false, 'a PR is drawn as the forge gave it')
    assert.deepEqual([...s.checkouts], [['github.com/jl/gad', '/p/gad']])
    assert.deepEqual(s.pipes.hosts[0].pipes[0], PIPE)
    assert.deepEqual(s.pipes.skipped, { [GATE_KEY]: '9001@8c41d2e' })
    assert.deepEqual([...s.pipes.dismissed], ['gl:h:p:1'])
    assert.equal(s.agents.length, 1)
    await fx.refresh()
    assert.deepEqual(asked(api).slice(2), ['GET /v1/prs?refresh=true', 'GET /v1/pipelines?refresh=true'])
    assert.deepEqual([s.refreshing, s.pipes.refreshing], [false, false])
  } finally {
    done()
  }
})

test('a dominusd that won’t answer is said in the footer, and nothing is left refreshing', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io } = world(dir)
    io.api = { ...io.api, ensure: async () => false }
    const fx = monitorsEffects(s, io)
    await fx.refresh()
    assert.deepEqual(s.note, { text: "dominusd isn't answering", tone: 'bad' })
    assert.deepEqual([s.refreshing, s.pipes.refreshing, s.hosts], [false, false, []])
  } finally {
    done()
  }
})

test('ctrl+s asks dominusd to start the marked PRs with the drawer’s options, then goes to Running and reads the attach records', async () => {
  const { dir, s, done } = fresh()
  try {
    writeFileSync(join(dir, 'attached.json'), JSON.stringify({ [PR.url]: { watch: { pipeline: true, comments: true, rebase: true, ping: true }, until: 'merged', model: 'sonnet', effort: 'medium', brief: '', at: NOW } }))
    const { io, api } = world(dir)
    const fx = monitorsEffects(s, io)
    await fx.load()
    setAgents(s, [])
    s.view = 'prs'
    for (const k of ['*', '\r', '4']) onKey(s, k)
    await fx.run(onKey(s, '\x13'))
    const sent = api.find(c => c.path === '/v1/monitors/pr')
    assert.equal(sent?.query, 'wait=true')
    assert.deepEqual(sent?.body, {
      prUrls: [PR.url, OTHER.url],
      watch: { pipeline: true, comments: true, rebase: true, ping: true },
      until: 'merged',
      model: 'sonnet',
      effort: 'medium',
      brief: '',
    })
    assert.equal(s.view, 'running')
    assert.equal(s.drawer, null)
    assert.equal(s.prs.marked.size, 0)
    assert.deepEqual(s.note, { text: 'Started a monitor on #77', tone: 'ok' })
    assert.deepEqual(Object.keys(s.attached), [PR.url])
  } finally {
    done()
  }
})

test('a start that failed says why, and the drawer stays to try again; one under way says so', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io } = world(dir, {}, { 'POST /v1/monitors/pr': () => ({ status: 200, body: { isOk: false, tone: 'bad', message: "Couldn't start jl/gad #77: Error: not logged in" } }) })
    const fx = monitorsEffects(s, io)
    await fx.load()
    s.view = 'prs'
    onKey(s, '\r')
    await fx.run(onKey(s, '\x13'))
    assert.deepEqual(s.note, { text: "Couldn't start jl/gad #77: Error: not logged in", tone: 'bad' })
    assert.equal(s.view, 'prs')
    assert.notEqual(s.drawer, null)
    const busy = world(dir, {}, { 'POST /v1/monitors/pr': () => ({ status: 200, body: { isOk: true, tone: 'info', message: 'Starting a monitor…' } }) })
    await monitorsEffects(s, busy.io).run(onKey(s, '\x13'))
    assert.deepEqual(s.note, { text: 'Starting a monitor…', tone: 'sub' })
    assert.equal(s.view, 'prs', 'one already starting leaves the drawer as it is')
  } finally {
    done()
  }
})

test('↵ opens the session in the hub and closes; a with nothing waiting says so; x stops it through dominusd, a stops asking', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io, calls, views, api } = world(dir)
    const fx = monitorsEffects(s, io, { layout: 'layout-1' })
    await fx.load()
    await fx.run(onKey(s, '\r'))
    assert.deepEqual(calls.at(-1), ['go', 's1'])
    assert.deepEqual(views, ['quit'])
    await fx.run(onKey(s, 'a'))
    assert.equal(s.panel, null)
    assert.equal(s.note?.text, 'Nothing waits on gad #77')
    onKey(s, 'x')
    await fx.run(onKey(s, 'a'))
    assert.deepEqual(calls.at(-1), ['dontAskStop'])
    assert.deepEqual(asked(api).at(-1), 'POST /v1/monitors/s1:t1/stop')
    assert.equal(s.options.askStop, false)
    assert.deepEqual(s.note, { text: 'Stopped PR #77; monitor #77 keeps running', tone: 'ok' })
  } finally {
    done()
  }
})

test('a monitor already gone, or one that won’t stop, says so in its own tone', async () => {
  const { dir, s, done } = fresh()
  try {
    const gone = world(dir, {}, { 'POST /v1/monitors/s1:t1/stop': () => ({ status: 200, body: { isOk: false, tone: 'warn', message: "Couldn't find the process" } }) })
    const fx = monitorsEffects(s, gone.io)
    await fx.load()
    onKey(s, 'x')
    await fx.run(onKey(s, 'x'))
    assert.deepEqual(s.note, { text: "Couldn't find the process", tone: 'warn' })
    const denied = world(dir, {}, { 'POST /v1/monitors/s1:t1/stop': () => ({ status: 200, body: { isOk: false, tone: 'bad', message: "Couldn't stop PR #77: EPERM" } }) })
    onKey(s, 'x')
    await monitorsEffects(s, denied.io).run(onKey(s, 'x'))
    assert.deepEqual(s.note, { text: "Couldn't stop PR #77: EPERM", tone: 'bad' })
  } finally {
    done()
  }
})

test('o opens the PR with xdg-open, without waiting for it', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io, calls } = world(dir)
    const fx = monitorsEffects(s, io)
    await fx.load()
    await fx.run(onKey(s, 'o'))
    assert.deepEqual(calls.at(-1), ['spawn', 'xdg-open', ['https://github.com/jl/gad/pull/77'], undefined])
    assert.match(s.note?.text ?? '', /Opened/)
  } finally {
    done()
  }
})

test('a session the hub can’t open says why and stays open', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io, views } = world(dir, { go: async () => ({ ok: false, message: 'The hub isn’t running' }) })
    const fx = monitorsEffects(s, io)
    await fx.load()
    await fx.run(onKey(s, '\r'))
    assert.deepEqual(views, [])
    assert.deepEqual(s.note, { text: 'The hub isn’t running', tone: 'bad' })
  } finally {
    done()
  }
})

test('y on a gate asks dominusd to run it, says so, and shows the pipelines as dominusd fetched them after', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io, api } = world(dir, {}, { [`POST /v1/pipelines/${PIPE_KEY}/gates/${GATE_KEY}/run`]: () => ({ status: 200, body: { isOk: false, tone: 'warn', message: "deploy:prod-eu changed since it was shown (running), so it didn't run" } }) })
    const fx = monitorsEffects(s, io)
    await fx.run({ do: 'gate', pipe: PIPE, gate: PIPE.gates[0] })
    assert.deepEqual(asked(api), [`POST /v1/pipelines/${PIPE_KEY}/gates/${GATE_KEY}/run?wait=true`, 'GET /v1/pipelines'])
    assert.deepEqual(s.note, { text: "deploy:prod-eu changed since it was shown (running), so it didn't run", tone: 'warn' })
    assert.equal(s.pipes.hosts[0].pipes.length, 1)
  } finally {
    done()
  }
})

test('m asks dominusd to watch a pipeline, then goes to Running and selects it once it’s listed', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io, api } = world(dir)
    const fx = monitorsEffects(s, io)
    s.view = 'pipes'
    await fx.run({ do: 'watchPipe', target: PIPE.url })
    assert.deepEqual(api.at(-1)?.body, { target: PIPE.url })
    assert.equal(s.view, 'running')
    assert.deepEqual(s.run.want, ['target:https://gitlab.example.com/platform/api/-/pipelines/4512'])
    const watcher = { ...AGENT, id: 's9', title: 'pipeline platform/api #4512', prompt: `/dominus:pipeline-watch ${PIPE.url}`, monitors: [{ ...AGENT.monitors[0], key: 's9:t1', kind: 'python3', command: 'python3 watch_pipeline.py' }] } as Agent
    setAgents(s, [AGENT, watcher])
    assert.equal(s.run.sel, 's9:t1')
  } finally {
    done()
  }
})

test('the Logs form asks dominusd what it can watch from in the tab’s folder; ctrl+s starts a log-watcher there', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io, calls, api } = world(dir)
    const fx = monitorsEffects(s, io, { layout: 'layout-3' })
    await fx.readLogsWorld()
    assert.deepEqual(calls[0], ['tabFolder', 'layout-3'])
    assert.deepEqual(asked(api), [`GET /v1/logs/sources?folder=${encodeURIComponent(dir)}`])
    assert.equal(s.logs.folder, dir)
    assert.deepEqual(s.logs.blocked, { elastic: 'elastic' })
    s.view = 'logs'
    s.logs.task = '500s on /v2/export'
    onKey(s, '\x1b[C')
    assert.deepEqual([s.logs.env, s.logs.source], ['qa', 'kubernetes'])
    s.logs.field = 'task'
    await fx.run(onKey(s, '\x13'))
    assert.deepEqual(api.at(-1)?.body, { env: 'qa', source: 'kubernetes', folder: dir, level: 'warn', for: '2h', watchFor: '500s on /v2/export', model: 'haiku', effort: 'low', isProtected: false })
    assert.deepEqual(s.run.want, ['name:logs qa'])
    assert.equal(s.view, 'running')
    assert.equal(s.logs.task, '', 'the form is ready for the next')
  } finally {
    done()
  }
})

test('P saves pipelines from PR monitors and asks for a fetch; n skips and d dismisses through dominusd, u puts one back', async () => {
  const { dir, s, done } = fresh()
  try {
    const { io, calls, api } = world(dir)
    const fx = monitorsEffects(s, io)
    await fx.load()
    s.view = 'pipes'
    await fx.run(onKey(s, 'P'))
    assert.deepEqual(calls.find(c => c[0] === 'setFromPrs'), ['setFromPrs', false])
    assert.equal(asked(api).at(-1), 'GET /v1/pipelines?refresh=true')
    await fx.run({ do: 'skipGate', pipe: PIPE, gate: PIPE.gates[0] })
    await fx.run({ do: 'dismissPipe', key: PIPE_KEY, on: true })
    await fx.run({ do: 'dismissPipe', key: PIPE_KEY, on: false })
    // Each read dominusd's list again once it answered, so the list is its.
    assert.deepEqual(asked(api).slice(-6), [
      `POST /v1/pipelines/${PIPE_KEY}/gates/${GATE_KEY}/skip`,
      'GET /v1/pipelines',
      `POST /v1/pipelines/${PIPE_KEY}/dismiss`,
      'GET /v1/pipelines',
      `DELETE /v1/pipelines/${PIPE_KEY}/dismiss`,
      'GET /v1/pipelines',
    ])
    const failing = world(dir, {}, { [`POST /v1/pipelines/${PIPE_KEY}/dismiss`]: () => ({ status: 404, body: { title: 'That pipeline is gone' } }) })
    await monitorsEffects(s, failing.io).run({ do: 'dismissPipe', key: PIPE_KEY, on: true })
    assert.deepEqual(s.note, { text: 'That pipeline is gone', tone: 'bad' })
  } finally {
    done()
  }
})

test('the panel settles through dominusd, re-reads the proposals, and closes green once the monitor has none left', async () => {
  const { dir, s, done } = fresh()
  try {
    const retry: Proposal = { id: 'p1', kind: 'retry', status: 'pending', title: 'Retry test:unit', claude_session: 's1', at: NOW, job: { name: 'test:unit' } }
    let waiting = [retry]
    const { io, calls, views } = world(dir, { proposals: () => waiting })
    io.approvals.api = proposalApi((verb, id) => {
      calls.push(['approval', verb, id])
      waiting = []
      return { isOk: true, message: 'Retried' }
    })
    const fx = monitorsEffects(s, io, { layout: 'layout-1' })
    await fx.load()
    assert.equal(s.proposals.length, 1)
    onKey(s, 'a')
    assert.equal(s.panel?.key, 's1:t1')
    // The view's draw says all of it was on screen.
    s.panel.ap.hidden = false
    await fx.run(onKey(s, 'a'))
    assert.deepEqual(calls.at(-1), ['approval', 'approve', 'p1'])
    assert.equal(s.panel, null)
    assert.deepEqual(s.note, { text: 'Retried · nothing left on gad #77', tone: 'ok' })
    assert.deepEqual(s.proposals, [])
    assert.deepEqual(views, [])
  } finally {
    done()
  }
})

test('g in the panel goes to the session that proposed it, in this window, and closes Monitors', async () => {
  const { dir, s, done } = fresh()
  try {
    const retry: Proposal = { id: 'p1', kind: 'retry', status: 'pending', title: 'Retry test:unit', claude_session: 's1', at: NOW }
    const { io, calls, views } = world(dir, { proposals: () => [retry] })
    const fx = monitorsEffects(s, io, { layout: 'layout-1' })
    await fx.load()
    onKey(s, 'a')
    await fx.run(onKey(s, 'g'))
    assert.deepEqual(calls.at(-1), ['go', 's1'])
    assert.deepEqual(views, ['quit'])
  } finally {
    done()
  }
})

type Fx = ReturnType<typeof monitorsEffects>
type S = ReturnType<typeof fresh>['s']

// The view's draw: all of a short proposal fits, so drawing it counts it as
// seen.
const drawn = (s: S) => () => {
  if (s.panel) s.panel.ap.hidden = false
}

function keys(s: S, fx: Fx) {
  const io: KeysIo = {
    closes: key => key === 'CLOSE',
    clickCloses: () => false,
    close: () => {},
    closeWhenDone: () => fx.closeWhenDone(),
    input: () => false,
    act: a => fx.run(a),
    draw: drawn(s),
  }
  return keyReader(s, io)
}

const turn = () => new Promise(r => setImmediate(r))

test('aa in one read approves only the first proposal, never the one its settle drew', async () => {
  const { dir, s, done } = fresh()
  try {
    const one: Proposal = { id: 'p1', kind: 'retry', status: 'pending', title: 'Retry test:unit', claude_session: 's1', at: NOW }
    const two: Proposal = { ...one, id: 'p2', title: 'Retry test:e2e' }
    let waiting = [one, two]
    const { io, calls } = world(dir, { proposals: () => waiting })
    io.approvals.api = proposalApi((verb, id) => {
      calls.push(['approval', verb, id])
      waiting = waiting.filter(w => w.id !== id)
      return { isOk: true, message: 'Retried' }
    })
    const fx = monitorsEffects(s, { ...io, draw: drawn(s) })
    await fx.load()
    const take = keys(s, fx)
    take([{ key: 'a' }])
    take([{ key: 'a' }, { key: 'a' }])
    for (let i = 0; i < 5; i++) await turn()
    assert.deepEqual(calls.filter(c => c[0] === 'approval'), [['approval', 'approve', 'p1']])
    assert.equal(s.panel?.ap.list[0]?.id, 'p2')
  } finally {
    done()
  }
})

test('a close key while a slow panel action holds the keys after it closes when done, or now when pressed again', async () => {
  const { dir, s, done } = fresh()
  try {
    const retry: Proposal = { id: 'p1', kind: 'retry', status: 'pending', title: 'Retry test:unit', claude_session: 's1', at: NOW }
    let arrive = () => {}
    const { io, views } = world(dir, {
      proposals: () => [retry],
      go: () => new Promise(resolve => (arrive = () => resolve({ ok: false, message: 'no window' }))),
    })
    const fx = monitorsEffects(s, io)
    await fx.load()
    const take = keys(s, fx)
    take([{ key: 'a' }])
    take([{ key: 'g' }, { key: 'j' }])
    take([{ key: 'CLOSE' }])
    assert.match(s.panel?.ap.busy ?? '', /^Closes when this is done/)
    assert.deepEqual(views, [])
    take([{ key: 'CLOSE' }])
    assert.deepEqual(views, ['quit'], 'while the session is still opening')
    arrive()
    await turn()
  } finally {
    done()
  }
})
