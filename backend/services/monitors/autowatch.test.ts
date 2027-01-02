import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import { PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'autowatch-'))

const { FRESH_MS, MOST_PER_LOOK, UNLISTED_MS, autoWatcher, githubMine, gitlabMine, toWatch } = await import('./autowatch.ts')
const { projectsOf } = await import('../../clients/forge/hosts.ts')
const { minePath } = await import('../../clients/forge/mine.ts')
type Mine = import('./autowatch.ts').Mine
type RunRow = import('./rows.ts').RunRow
type HostResult = import('../../clients/forge/prs.ts').HostResult
type Settings = import('../../settings/catalog.ts').Settings
type Result = import('../../core/result.ts').Result

const NOW = Date.parse('2026-12-08T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const quiet = { debug() {}, info() {}, warn() {}, error() {} }

const gl = (o: Partial<Mine> = {}): Mine => ({ forge: 'gl', host: 'gitlab.com', project: 'acme/api', id: 1, url: 'https://gitlab.com/acme/api/-/pipelines/1', ref: 'main', sha: '', isLive: true, at: NOW - 60_000, pr: 0, ...o })

const pipeRow = (target: string, group = 'watching') => ({ kind: 'pipe', group, pipeTarget: target, url: '', pr: null }) as unknown as RunRow
const prRow = (url: string, head = '', group = 'watching') => ({ kind: 'pr', group, pipeTarget: '', url, pr: head ? { head } : null }) as unknown as RunRow

test('your GitLab pipelines: not scheduled, not a parent’s child, not another user’s; a PR’s names its number', () => {
  const list = [
    { id: 5, status: 'running', source: 'push', ref: 'feat', sha: 'f5', web_url: 'https://gitlab.com/acme/api/-/pipelines/5', created_at: ago(2), user: { username: 'Jo' } },
    { id: 6, status: 'success', source: 'merge_request_event', ref: 'refs/merge-requests/12/head', web_url: 'https://gitlab.com/acme/api/-/pipelines/6', created_at: ago(3), user: { username: 'jo' } },
    { id: 7, status: 'running', source: 'schedule', ref: 'main', web_url: 'u7', user: { username: 'jo' } },
    { id: 8, status: 'running', source: 'parent_pipeline', ref: 'main', web_url: 'u8', user: { username: 'jo' } },
    { id: 9, status: 'running', source: 'push', ref: 'main', web_url: 'u9', user: { username: 'sam' } },
  ]
  assert.deepEqual(gitlabMine(list, 'gitlab.com', 'acme/api', 'jo'), [
    { forge: 'gl', host: 'gitlab.com', project: 'acme/api', id: 5, url: 'https://gitlab.com/acme/api/-/pipelines/5', ref: 'feat', sha: 'f5', isLive: true, at: NOW - 120_000, pr: 0 },
    { forge: 'gl', host: 'gitlab.com', project: 'acme/api', id: 6, url: 'https://gitlab.com/acme/api/-/pipelines/6', ref: 'refs/merge-requests/12/head', sha: '', isLive: false, at: NOW - 180_000, pr: 12 },
  ])
})

test('your GitHub runs: by who triggered them, not scheduled; a PR’s names its number', () => {
  const answer = {
    workflow_runs: [
      { id: 50, status: 'in_progress', event: 'push', head_branch: 'main', html_url: 'https://github.com/jd/gizmo/actions/runs/50', run_started_at: ago(1), triggering_actor: { login: 'jo' }, actor: { login: 'jo' }, pull_requests: [] },
      { id: 51, status: 'queued', event: 'pull_request', head_branch: 'feat', html_url: 'https://github.com/jd/gizmo/actions/runs/51', created_at: ago(2), actor: { login: 'Jo' }, pull_requests: [{ number: 9 }] },
      { id: 52, status: 'in_progress', event: 'schedule', head_branch: 'main', html_url: 'u52', actor: { login: 'jo' } },
      { id: 53, status: 'in_progress', event: 'push', head_branch: 'main', html_url: 'u53', triggering_actor: { login: 'sam' }, actor: { login: 'jo' } },
    ],
  }
  assert.deepEqual(
    githubMine(answer, 'github.com', PROJECT, 'jo').map(r => [r.id, r.isLive, r.pr]),
    [
      [50, true, 0],
      [51, true, 9],
    ],
  )
})

test('the API asks for your runs since a time', () => {
  const since = Date.parse('2026-12-08T11:30:00.000Z')
  assert.equal(minePath('gl', 'grp/api', 'jo', since), 'projects/grp%2Fapi/pipelines?username=jo&updated_after=2026-12-08T11%3A30%3A00.000Z&per_page=20')
  assert.equal(minePath('gh', PROJECT, 'jo', since), 'repos/jd/gizmo/actions/runs?actor=jo&created=%3E%3D2026-12-08T11%3A30%3A00Z&per_page=20')
})

test('it looks in Settings’ projects, your open PRs’ and your clones’, each once', () => {
  const hosts = [
    { forge: 'gl', host: 'gitlab.com', prs: [{ repo: 'acme/api', mine: true }, { repo: 'acme/theirs', mine: false }] },
    { forge: 'gh', host: 'github.com', prs: [{ repo: PROJECT, mine: true }] },
  ] as unknown as HostResult[]
  const clones = ['gitlab.com/acme/api', 'gitlab.com/acme/web', 'github.com/jd/other']
  assert.deepEqual(projectsOf('gl', 'gitlab.com', ['gitlab.com/acme/Ops', 'github.com/u/x'], hosts, clones), ['acme/Ops', 'acme/api', 'acme/web'])
  assert.deepEqual(projectsOf('gh', 'github.com', [], hosts, clones), [PROJECT, 'jd/other'])
})

test('it watches what runs, is fresh, is new to it and nothing watches yet', () => {
  const c = { running: [] as RunRow[], prs: [], started: new Set<string>(), now: NOW }
  assert.deepEqual(toWatch([gl()], c).length, 1)
  assert.equal(toWatch([gl({ isLive: false })], c).length, 0)
  assert.equal(toWatch([gl({ at: NOW - FRESH_MS - 1 })], c).length, 0)
  assert.equal(toWatch([gl()], { ...c, started: new Set(['gl:gitlab.com:acme/api:1']) }).length, 0)
  assert.equal(toWatch([gl()], { ...c, running: [pipeRow('https://gitlab.com/acme/api/-/pipelines/1')] }).length, 0)
  assert.equal(toWatch([gl()], { ...c, running: [pipeRow('https://gitlab.com/acme/api/-/pipelines/1', 'ended')] }).length, 1)
})

test('a babysat PR’s pipeline is the babysitter’s: its PR’s, or its branch’s', () => {
  const c = { running: [prRow('https://gitlab.com/acme/api/-/merge_requests/12', 'feat')], prs: [], started: new Set<string>(), now: NOW }
  assert.equal(toWatch([gl({ pr: 12 })], c).length, 0)
  assert.equal(toWatch([gl({ ref: 'feat' })], c).length, 0)
  assert.equal(toWatch([gl({ ref: 'main' }), gl({ id: 2, pr: 13 })], c).length, 2)
  const fromList = { ...c, running: [prRow(pullUrl(9))], prs: [{ url: pullUrl(9), head: 'fix' }] as never }
  assert.equal(toWatch([{ ...gl({ ref: 'fix' }), forge: 'gh', host: 'github.com', project: PROJECT }], fromList).length, 0)
})

test('a babysitter still starting, or between re-arms, owns its PR’s pipeline', () => {
  const c = { running: [] as RunRow[], babysitting: ['https://gitlab.com/acme/api/-/merge_requests/12'], prs: [{ url: 'https://gitlab.com/acme/api/-/merge_requests/12', head: 'feat' }] as never, started: new Set<string>(), now: NOW }
  assert.equal(toWatch([gl({ pr: 12 })], c).length, 0)
  assert.equal(toWatch([gl({ ref: 'feat' })], c).length, 0)
  assert.equal(toWatch([gl({ id: 2, pr: 13, ref: 'other' })], c).length, 1)
  assert.equal(toWatch([gl({ pr: 12 })], { ...c, babysitting: ['https://gitlab.com/acme/api/-/pipelines/5'] }).length, 1)
})

test('a PR whose monitor is about to start keeps its pipeline for that monitor, and one that gets none is watched', () => {
  const pr = { forge: 'gl', host: 'gitlab.com', repo: 'acme/api', number: 12, url: 'https://gitlab.com/acme/api/-/merge_requests/12', head: 'feat', mine: true }
  const c = { running: [] as RunRow[], prs: [pr] as never, monitorDue: () => true, started: new Set<string>(), now: NOW }
  assert.equal(toWatch([gl({ pr: 12 })], c).length, 0)
  assert.equal(toWatch([gl({ ref: 'feat' })], c).length, 0)
  assert.equal(toWatch([gl({ ref: 'main' }), gl({ id: 2, pr: 13 })], c).length, 2)
  assert.equal(toWatch([gl({ pr: 12 })], { ...c, monitorDue: () => false }).length, 1)
})

test('a PR not in the list yet gets a few minutes to show up, while new PRs get a monitor', () => {
  const c = { running: [] as RunRow[], prs: [], monitorsNew: () => true, started: new Set<string>(), now: NOW }
  assert.equal(toWatch([gl({ pr: 12 })], c).length, 0)
  assert.equal(toWatch([gl({ pr: 12, at: NOW - UNLISTED_MS - 1 })], c).length, 1)
  assert.equal(toWatch([gl({ pr: 12 })], { ...c, monitorsNew: () => false }).length, 1)
  assert.equal(toWatch([gl({ ref: 'main' })], c).length, 1)
})

test('the run on main after a merge is the PR’s monitor’s, and a young one waits while a merge may be its own', () => {
  const url = 'https://gitlab.com/acme/api/-/merge_requests/12'
  const c = { running: [] as RunRow[], prs: [], started: new Set<string>(), now: NOW }
  assert.equal(toWatch([gl({ sha: 'c1' }), gl({ id: 2, sha: 'c2' })], { ...c, followed: new Set(['c1']) }).length, 1)
  const open = { ...c, running: [prRow(url, 'feat')], followsMerges: () => true, baseOf: () => 'main' }
  assert.equal(toWatch([gl()], open).length, 0)
  assert.equal(toWatch([gl({ at: NOW - UNLISTED_MS - 1 })], open).length, 1)
  assert.equal(toWatch([gl({ ref: 'release' }), gl({ id: 2, project: 'acme/web' })], open).length, 2)
  assert.equal(toWatch([gl()], { ...open, followsMerges: () => false }).length, 1)
})

function world(over: { settings?: Partial<Settings>; hosts?: HostResult[]; answer?: unknown; watch?: (url: string, file: string) => Promise<Result> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'autowatch-'))
  const watched: string[] = []
  const calls: string[] = []
  let refreshed = 0
  let hosts: HostResult[] = over.hosts ?? [{ forge: 'gl', host: 'gitlab.com', me: 'jo', at: 0, ms: 0, prs: [{ repo: 'acme/api', mine: true }], ok: true }] as unknown as HostResult[]
  const runs = Array.from({ length: 7 }, (_, i) => ({ id: 100 + i, status: 'running', source: 'push', ref: `b${i}`, web_url: `https://gitlab.com/acme/api/-/pipelines/${100 + i}`, created_at: ago(1), user: { username: 'jo' } }))
  const w = autoWatcher({
    settings: () => ({ 'monitors.gitlab': true, 'monitors.gitlabHosts': ['gitlab.com'], 'monitors.github': false, 'monitors.githubHosts': [], 'monitors.pipelines.projects': [], automations: rulesWith(), ...over.settings }) as Settings,
    hosts: () => hosts,
    refreshPrs: async () => {
      refreshed++
      hosts = [{ forge: 'gl', host: 'gitlab.com', me: 'jo', at: 1, ms: 0, prs: [{ repo: 'acme/api', mine: true }], ok: true }] as unknown as HostResult[]
    },
    running: () => [],
    babysitting: () => [],
    monitorDue: () => false,
    followed: () => new Set(),
    baseOf: () => '',
    checkouts: () => new Map(),
    call: async (_f, _h, path) => {
      calls.push(path)
      return over.answer ?? runs
    },
    watch: async url => {
      watched.push(url)
      return over.watch ? over.watch(url, join(dir, 'autowatch.json')) : { isOk: true, tone: 'ok', message: 'started' }
    },
    file: join(dir, 'autowatch.json'),
    now: () => NOW,
    log: quiet,
  })
  return { w, watched, calls, refreshed: () => refreshed, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('a look starts a few watchers at most, each pipeline once, the rest on the next look', async () => {
  const x = world()
  try {
    assert.equal((await x.w.look()).length, MOST_PER_LOOK)
    assert.equal((await x.w.look()).length, 7 - MOST_PER_LOOK)
    assert.deepEqual(await x.w.look(), [])
    assert.equal(new Set(x.watched).size, 7)
    assert.equal(x.refreshed(), 0)
  } finally {
    x.done()
  }
})

test('a pipeline is recorded as started before its watcher starts, so a failed start or a dominusd that stops in between never gets a second watcher on the run', async () => {
  const recorded: number[] = []
  let calls = 0
  const x = world({
    watch: async (_url, file) => {
      recorded.push(Object.keys(JSON.parse(readFileSync(file, 'utf8')).started).length)
      calls++
      if (calls === 1) throw new Error('the watcher would not start')
      return { isOk: true, tone: 'ok', message: 'started' }
    },
  })
  const why = 'Record a pipeline as started before its watcher starts. If dominusd stops or the start fails in between, the next look would otherwise start a second watcher on the same run.'
  try {
    assert.deepEqual(await x.w.look(), [])
    assert.deepEqual(recorded, [1], why)
    await x.w.look()
    await x.w.look()
    assert.deepEqual(recorded, [1, 2, 3, 4, 5, 6, 7], why)
    const first = x.watched[0]
    assert.equal(x.watched.filter(u => u === first).length, 1, why)
  } finally {
    x.done()
  }
})

test('a new PR’s pipeline is left for its monitor only while the rule that starts one is on', async () => {
  const answer = [{ id: 5, status: 'running', source: 'merge_request_event', ref: 'refs/merge-requests/12/head', web_url: 'https://gitlab.com/acme/api/-/pipelines/5', created_at: ago(1), user: { username: 'jo' } }]
  const on = world({ answer, settings: { automations: rulesWith({ 'gitlab-opened-me-monitor': { isOn: true } }) } })
  const off = world({ answer })
  try {
    assert.deepEqual(await on.w.look(), [])
    assert.deepEqual(await off.w.look(), ['https://gitlab.com/acme/api/-/pipelines/5'])
  } finally {
    on.done()
    off.done()
  }
})

test('switched off, or with no forge on, it looks at nothing; without your login it reads the PRs first', async () => {
  const off = world({ settings: { automations: rulesWith({ 'gitlab-run-me-watch': { isOn: false } }) } })
  const none = world({ settings: { 'monitors.gitlab': false } })
  const fresh = world({ hosts: [] })
  try {
    assert.deepEqual(await off.w.look(), [])
    assert.deepEqual(await none.w.look(), [])
    assert.deepEqual([off.calls, none.calls], [[], []])
    assert.equal((await fresh.w.look()).length, MOST_PER_LOOK)
    assert.equal(fresh.refreshed(), 1)
  } finally {
    off.done()
    none.done()
    fresh.done()
  }
})

test('a pipeline you watch by its branch has its monitor, and a newer one on that branch has none yet', () => {
  const c = { running: [] as RunRow[], prs: [], started: new Set<string>(), now: NOW }
  const onBranch = (...lines: string[]) => ({ ...pipeRow('gitlab.com/acme/api@main'), m: { event: null, history: [{ events: lines.map(line => ({ line, tag: 'watch', at: 1 })) }] } }) as unknown as RunRow
  const attached = onBranch('[watch] attached https://gitlab.com/acme/api/-/pipelines/1 "pipeline 1" on main at c0ffee00, running')
  const ids = (running: RunRow[]) => toWatch([gl(), gl({ id: 2 }), gl({ id: 3, ref: 'release' })], { ...c, running }).map(m => m.id)
  assert.deepEqual(ids([attached]), [2, 3])
  assert.deepEqual(ids([onBranch()]), [3], 'until it says which one it took, neither gets a second monitor')
})

test('a pipeline monitor still starting owns its pipeline, by link or by branch', () => {
  const c = { running: [] as RunRow[], prs: [], started: new Set<string>(), now: NOW }
  const ids = (babysitting: string[]) => toWatch([gl(), gl({ id: 2, ref: 'release' })], { ...c, babysitting }).map(m => m.id)
  assert.deepEqual(ids(['https://gitlab.com/acme/api/-/pipelines/1']), [2])
  assert.deepEqual(ids(['gitlab.com/acme/api@main']), [2])
  assert.deepEqual(ids(['gitlab.com/acme/web@main']), [1, 2])
})
