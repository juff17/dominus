import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { GITLAB_HOST, LOGIN, PROJECT, TEAM_PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'
import type { Pipe } from '../../clients/forge/pipelines.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import type { MonitorsWorld } from './monitors-world.ts'

const dir = mkdtempSync(join(tmpdir(), 'monitors-pipes-'))
after(() => rmSync(dir, { recursive: true, force: true }))
process.env.AGENT_HUB_LOG_DIR ??= dir
const { monitors } = await import('./model.ts')
const { load } = await import('../../settings/settings.ts')

const NOW = Date.UTC(2026, 10, 11, 12)
const PR = { forge: 'gh', host: 'github.com', repo: PROJECT, number: 77, url: pullUrl(77), createdAt: NOW, pipeline: { state: 'passed', job: '', done: 1, total: 1 }, mine: true } as unknown as Pr
const PIPE = { forge: 'gl', host: GITLAB_HOST, project: TEAM_PROJECT, id: 4512, ref: 'v2.14.0', sha: '8c41d2e', state: 'manual', gates: [], pr: '', prRef: '', from: ['branches'] } as unknown as Pipe
const host = (prs: Pr[]): HostResult => ({ forge: 'gh', host: 'github.com', me: LOGIN, at: NOW, ms: 5, prs, ok: true })
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise(r => setImmediate(r))
  }
}

let n = 0
function world(more: Partial<MonitorsWorld> = {}) {
  const calls: string[] = []
  const settings = { ...load(), 'monitors.githubHosts': ['github.com'], 'monitors.gitlabHosts': [] }
  const own = mkdtempSync(join(dir, `${++n}-`))
  const w: MonitorsWorld = {
    forge: { fetch: async () => host([PR]) },
    start: async () => assert.fail('nothing starts'),
    settings: () => settings,
    plugin: () => true,
    pipelines: { fetch: async q => (calls.push('pipes'), { forge: q.forge, host: q.host, at: NOW, ms: 1, pipes: [], ok: true }), run: async () => ({ ok: true }) },
    jobs: { read: async pipe => (calls.push('jobs'), { pipe: { ...pipe, state: 'running' }, jobs: [], isLive: true }), log: async () => ({ lines: [], isCut: false }), cancel: async () => {}, retryAll: async () => {} },
    cacheFile: join(own, 'cache.json'),
    attachedFile: join(own, 'attached.json'),
    reviewAgentsFile: join(own, 'review-agents.json'),
    run: async () => ({ ok: true, out: '', err: '', exit: 0 }),
    known: () => [],
    home: own,
    now: () => NOW,
    ...more,
  }
  return { w, calls }
}

test('a refresh under way keeps what a cancel made of a pipeline meanwhile, unless it read something newer', async () => {
  const at = (state: Pipe['state'], updated: string): Pipe => ({ ...PIPE, state, updated })
  const { w } = world()
  let fetched = at('running', '2026-11-11T12:00:00Z')
  let reading = Promise.withResolvers<void>()
  const m = monitors({
    ...w,
    pipelines: { ...w.pipelines, fetch: async q => (await reading.promise, { forge: 'gl' as const, host: GITLAB_HOST, at: NOW, ms: 1, pipes: q.forge === 'gh' ? [{ ...fetched, from: ['mine' as const] }] : [], ok: true as const }) },
    jobs: { ...w.jobs, read: async pipe => ({ pipe: { ...pipe, state: 'canceled', updated: '2026-11-11T12:01:00Z' }, jobs: [], isLive: false }) },
  }, () => [], () => [])
  m.data.hosts = [host([PR])]
  m.data.pipes.hosts = [{ forge: 'gl', host: GITLAB_HOST, at: NOW, ms: 1, pipes: [fetched], ok: true }]
  const during = async () => {
    const refreshed = m.refreshPipes()
    await m.cancelJob(fetched)
    reading.resolve()
    await refreshed
    const [pipe] = m.data.pipes.hosts[0].pipes
    return [pipe.state, pipe.from]
  }
  assert.deepEqual(await during(), ['canceled', ['mine']])
  fetched = at('failed', '2026-11-11T12:02:00Z')
  reading = Promise.withResolvers<void>()
  assert.deepEqual(await during(), ['failed', ['mine']])
})

test('a job retried from anywhere has its pipeline read again, and a job of no listed pipeline reads nothing', async () => {
  const { w, calls } = world()
  const m = monitors(w, () => [], () => [])
  m.data.pipes.hosts = [{ forge: 'gl', host: PIPE.host, at: NOW, ms: 1, pipes: [{ ...PIPE, state: 'failed', broken: [{ id: '9000', name: 'scan', stage: 'scan' }] }], ok: true }]
  await m.jobRetried({ id: '1', runId: '' })
  assert.equal(calls.length, 0)
  await m.jobRetried({ id: '9000', runId: '' })
  assert.deepEqual(calls, ['jobs'])
  assert.deepEqual([m.data.pipes.hosts[0].pipes[0].state, m.data.pipes.rev], ['running', 1])
})

test('a GitHub job retried by its id from an older attempt has its run read again, and a GitLab pipeline of that number does not', async () => {
  const { w, calls } = world()
  const read: string[] = []
  const m = monitors({ ...w, jobs: { ...w.jobs, read: async pipe => (read.push(pipe.forge), w.jobs.read(pipe)) } }, () => [], () => [])
  const run: Pipe = { ...PIPE, forge: 'gh', host: 'github.com', project: PROJECT, id: 5, state: 'failed', broken: [{ id: '22', name: 'e2e', stage: '' }] }
  m.data.pipes.hosts = [{ forge: 'gh', host: 'github.com', at: NOW, ms: 1, pipes: [run, { ...run, id: 6 }], ok: true }, { forge: 'gl', host: GITLAB_HOST, at: NOW, ms: 1, pipes: [{ ...PIPE, id: 5 }], ok: true }]
  await m.jobRetried({ id: '2', runId: '5' })
  assert.deepEqual([read, calls], [['gh'], ['jobs']])
  assert.deepEqual(m.data.pipes.hosts[0].pipes.map(p => p.state), ['running', 'failed'])
})

test('polling: a PR whose newest run failed, with only an older run listed, has the pipelines read, a few times at most for each commit', async () => {
  const run = (id: number, sha: string): Pipe => ({ ...PIPE, forge: 'gh', host: 'github.com', project: PROJECT, id, sha, gates: [], state: 'failed', broken: [{ id: `${id}1`, name: 'unit', stage: '' }], pr: PR.url, from: ['mine'] })
  let pr: Pr = { ...PR, sha: 'aaa', pipeline: { state: 'failed', job: 'unit', done: 1, total: 1 } }
  let listed = [run(1, 'aaa')]
  const { w, calls } = world({ forge: { fetch: async () => host([pr]) } })
  const fetch = w.pipelines.fetch
  const m = monitors({ ...w, pipelines: { ...w.pipelines, fetch: async q => ({ ...(await fetch(q)), pipes: listed }) } }, () => [], () => [])
  m.data.pipes.hosts = [{ forge: 'gh', host: 'github.com', at: NOW, ms: 1, pipes: listed, ok: true }]
  const reads = async () => {
    const before = calls.filter(c => c === 'pipes').length
    await m.refreshForge('gh')
    await settle()
    return calls.filter(c => c === 'pipes').length - before
  }
  assert.equal(await reads(), 0, 'its own run is listed')
  pr = { ...pr, sha: 'bbb', pipeline: { ...pr.pipeline, state: 'running' } }
  assert.equal(await reads(), 0, 'nothing to press while it runs')
  pr = { ...pr, pipeline: { ...pr.pipeline, state: 'failed' } }
  assert.equal(await reads(), 1)
  listed = [run(2, 'bbb')]
  assert.equal(await reads(), 1)
  assert.equal(m.data.pipes.hosts[0].pipes[0].id, 2)
  assert.equal(await reads(), 0)
  listed = []
  pr = { ...pr, sha: 'ccc' }
  const more: number[] = []
  for (let i = 0; i < 6; i++) {
    more.push(await reads())
  }
  assert.deepEqual(more, [1, 1, 1, 0, 0, 0])
})
