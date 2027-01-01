import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { type AskedOf, askRoute } from '../../../tests/ask-route.ts'
import { PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'
import type { Agent, Monitor } from '../../agents/classify.ts'
import type { Proposal } from '../../agents/proposals.ts'
import type { Pr } from '../../clients/forge/prs.ts'
import { rec, records, writeAtomic } from '../../core/json.ts'
import type { Context } from '../../server/context.ts'
import { Problem } from '../../server/http.ts'
import { type Pipe, type PipeHost, gateKey, pipeKey } from '../../clients/forge/pipelines.ts'
import type { Monitors } from './model.ts'

const dir = mkdtempSync(join(tmpdir(), 'monitor-routes-'))
after(() => rmSync(dir, { recursive: true, force: true }))
process.env.XDG_STATE_HOME = dir
const { attachedFile } = await import('./attach.ts')
const { monitorRoutes } = await import('./routes.ts')
const { runRows } = await import('./rows.ts')
const { file } = await import('../../core/contract.ts')

type MonitorsData = Monitors['data']
const PIPE = { forge: 'gl', host: 'gitlab.example.com', project: PROJECT, id: 1, ref: 'main', prRef: '', gates: [], from: [] } as unknown as Pipe
const AGENT = { id: 's1', title: 'monitor #77', state: 'idle', monitors: [] } as unknown as Agent
const forge = (at: number) => ({ forge: 'gh', host: 'github.com', at, ok: true, prs: [] }) as unknown as MonitorsData['hosts'][number]

function open() {
  const seen = { agents: [AGENT], proposals: [] as Proposal[], reviews: new Map(), isBehind: false }
  const ctx = { agents: () => seen.agents, publish: () => {}, act: async (_asked: unknown, _name: string, _fields: unknown, work: () => Promise<unknown>) => ({ status: 200, json: await work() }) } as unknown as Context
  const data: MonitorsData = { hosts: [forge(1)], refreshing: false, pipes: { hosts: [{ forge: 'gl', host: PIPE.host, at: 1, ms: 1, ok: true, pipes: [PIPE] } as PipeHost], sources: [], skipped: {}, dismissed: new Set(), refreshing: false, rev: 0 }, attached: {}, checkouts: new Map(), autoWaits: new Map() }
  const cancelled: unknown[] = []
  const acted: number[] = []
  let read = () => {}
  const m = { data, running: () => runRows(seen.agents, data.hosts, '', seen.proposals), reviewStates: () => seen.reviews, arePipesBehind: () => seen.isBehind, runGate: async (pipe: Pipe) => (acted.push(pipe.id), { isOk: true, message: '' }), jobsOf: async () => (read(), { jobs: [{ id: '9', name: 'build', state: 'running' }], isLive: true }), cancelJob: async (_pipe: Pipe, job?: { id: string }) => (cancelled.push(job?.id ?? 'all'), { isOk: true, message: '' }) } as unknown as Monitors
  const { routes, resources = [] } = monitorRoutes(ctx, m, { retrying: {} as never, closeSession: async () => ({ isOk: true, message: '', tone: 'ok' }) as never })
  const versionOf = (topic: string) => JSON.stringify(resources.find(r => r.topic === topic)?.version())
  const quiet = (topic: string, changes: Record<string, () => void>) =>
    Object.entries(changes).flatMap(([what, change]) => {
      const was = versionOf(topic)
      change()
      return versionOf(topic) === was ? [what] : []
    })
  return { ask: (name: string, asked: AskedOf) => askRoute(routes, name, asked), data, seen, quiet, versionOf, cancelled, acted, onRead: (f: () => void) => void (read = f) }
}

const URL = pullUrl(7)
const watch = { key: 'k1', task: 't1', description: 'Watch it', kind: 'pr-babysit', command: `dominus-watch-pr ${URL}`, state: 'watching', busy: false, event: null, startedAt: 5, ended: null, history: [] } as Monitor
const WATCHER = { ...AGENT, id: 's2', title: 'watcher', prompt: '', repo: 'api', monitors: [watch] } as unknown as Agent
const withPr = (at: number) => ({ ...forge(at), me: 'me', prs: [{ forge: 'gh', host: 'github.com', repo: PROJECT, number: 7, url: URL, title: 'Retry', mine: true, review: false, draft: false, createdAt: 1, branch: { state: 'ok' }, reviews: {}, pipeline: { state: 'none' } } as unknown as Pr] })

test('an agent makes the monitors and the PRs out of date exactly when they show something else of it', async () => {
  const { ask, data, seen, versionOf } = open()
  data.hosts = [withPr(1)]
  const read = async () => {
    const now = await Promise.all(['monitors', 'prs'].map(async topic => [JSON.stringify(await ask(`GET /v1/${topic}`, {})), versionOf(topic)]))
    return now.flat()
  }
  const all = (...agents: unknown[]) => () => void (seen.agents = agents as Agent[])
  const of = (w: object) => ({ ...WATCHER, monitors: [{ ...watch, ...w }] })
  const askedFor = { id: 'p1', kind: 'reply', status: 'pending', at: 9, claude_session: 's2', title: 'Reply' } as unknown as Proposal
  const steps: [string, () => void, string][] = [
    ['an agent with no monitor works', all({ ...AGENT, state: 'working' }), ''],
    ['it is renamed, and says something', all({ ...AGENT, title: 'other', cmd: 'ls' }), ''],
    ['a monitor starts', all(AGENT, WATCHER), 'monitors prs'],
    ['its agent works', all(AGENT, { ...WATCHER, state: 'working', cmd: 'ls', stateSince: 9 }), ''],
    ['its agent is renamed', all(AGENT, { ...WATCHER, title: 'named' }), 'monitors'],
    ['its state', all(of({ state: 'action' })), 'monitors'],
    ['what it heard', all(of({ state: 'action', event: { at: 2, tag: 'ci', line: 'red' } })), 'monitors'],
    ['the words of what it heard', all(of({ state: 'action', event: { at: 2, tag: 'ci', line: 'green' } })), 'monitors'],
    ['when it started', all(of({ startedAt: 6 })), 'monitors'],
    ['another key', all(of({ key: 'k2' })), 'monitors prs'],
    ['another PR', all(of({ command: `dominus-watch-pr ${pullUrl(8)}` })), 'monitors prs'],
    ['another kind', all(of({ kind: 'log-watcher' })), 'monitors'],
    ['its words', all(of({ kind: 'log-watcher', description: 'The logs' })), 'monitors'],
    ['another agent has it', all({ ...of({}), id: 's3' }), 'monitors prs'],
    ['an approval of its agent', () => void (all(of({}))(), seen.proposals = [askedFor]), 'monitors'],
    ['the approval is handed back', () => void (seen.proposals = [{ ...askedFor, status: 'handed' } as Proposal]), 'monitors'],
    ['its end', all(of({ state: 'ended', ended: { at: 3, reason: 'merged' } })), 'monitors prs'],
    ['the reason of its end', all(of({ state: 'ended', ended: { at: 3, reason: 'closed' } })), 'monitors'],
    ['its agent leaves', all(AGENT), 'monitors'],
  ]
  let was = await read()
  for (const [what, change, wanted] of steps) {
    change()
    const now = await read()
    const isNew = now.map((x, i) => x !== was[i])
    was = now
    assert.deepEqual([isNew[0], isNew[2]], [isNew[1], isNew[3]], `${what}: the answer and its version`)
    assert.equal(['monitors', 'prs'].filter((_, i) => isNew[i * 2]).join(' '), wanted, what)
  }
})

test('everything else the monitors and PRs show makes them out of date when it changes', () => {
  const { data, seen, quiet } = open()
  assert.deepEqual(quiet('monitors', {
    'what is attached': () => writeAtomic(attachedFile(), '{"x":1}'),
    'a new read of the forge': () => void (data.hosts = [forge(2)]),
  }), [])
  assert.deepEqual(quiet('prs', {
    'a read under way': () => void (data.refreshing = true),
    'a new read of the forge': () => void (data.hosts = [forge(3)]),
    'a clone found': () => void data.checkouts.set(PROJECT, '/p'),
    'a clone that moved': () => void data.checkouts.set(PROJECT, '/q'),
    'a monitor that waits to start': () => void data.autoWaits.set('u', 'x'),
    'a review': () => void seen.reviews.set('u', { state: 'failed', note: 'a' }),
    'the note of a review': () => void seen.reviews.set('u', { state: 'failed', note: 'b' }),
  }), [])
})

test('everything the pipelines show makes them out of date when it changes', () => {
  const { data: { pipes }, seen, quiet } = open()
  assert.deepEqual(quiet('pipelines', {
    'a read under way': () => void (pipes.refreshing = true),
    'a pipeline that changed': () => void (pipes.rev += 1),
    'a list that is behind': () => void (seen.isBehind = true),
    'a new read of the forge': () => void (pipes.hosts = pipes.hosts.map(h => ({ ...h, at: 2 }))),
    'a gate skipped before': () => void (pipes.skipped = { g: '1' }),
    'one left out of the list': () => void pipes.dismissed.add('k'),
  }), [])
})

test('a cancel hits the one job it names, or the whole pipeline only when it names none', async () => {
  const { ask, cancelled } = open()
  const cancel = (body: object) => ask('POST /v1/pipelines/{pipelineKey}/actions', { params: { pipelineKey: pipeKey(PIPE) }, body: { action: 'cancel', ...body } })
  await Promise.all([{ jobId: null }, { jobID: '9' }, { jobId: '' }].map(body => assert.rejects(async () => cancel(body), (err: Problem) => err instanceof Problem && err.status === 422, JSON.stringify(body))))
  assert.deepEqual(cancelled, [])
  await cancel({ jobId: '9' })
  await cancel({})
  assert.deepEqual(cancelled, ['9', 'all'])
})

test('a Run or a retry sent from a PR’s row is refused when the pipeline is an older commit’s, and sent from anywhere else it goes', async () => {
  const { ask, data, acted } = open()
  const pr = { forge: 'gl', host: PIPE.host, repo: PROJECT, number: 7, url: URL, sha: 'bbb', headPipeline: 3 } as unknown as Pr
  data.hosts = [{ ...forge(1), prs: [pr] }]
  const gate = { id: '5', kind: 'job', name: 'deploy', stage: 'deploy', env: '', sha: 'aaa', url: '' } as const
  const send = (pipe: Partial<Pipe>, body: object) => {
    const at = { ...PIPE, pr: URL, gates: [gate], ...pipe } as Pipe
    data.pipes.hosts = [{ ...data.pipes.hosts[0], pipes: [at] }]
    return ask('POST /v1/pipelines/{pipelineKey}/actions', { params: { pipelineKey: pipeKey(at) }, body })
  }
  const key = (id: number) => gateKey({ ...PIPE, id }, gate)
  const isOutdated = (err: unknown) => err instanceof Problem && err.status === 409 && err.type === 'outdated'
  const old = { id: 2, sha: 'aaa' }
  await assert.rejects(async () => send(old, { action: 'run', gateKey: key(2), prUrl: URL }), isOutdated)
  await assert.rejects(async () => send(old, { action: 'retry', jobId: '9', prUrl: URL }), isOutdated)
  await assert.rejects(async () => send(old, { action: 'retry', prUrl: URL }), isOutdated)
  await assert.rejects(async () => send({ id: 3, sha: 'ccc' }, { action: 'run', gateKey: key(3), prUrl: pullUrl(8) }), isOutdated, 'a PR that left the list')
  assert.deepEqual(acted, [])
  await send({ id: 3, sha: 'ccc' }, { action: 'run', gateKey: key(3), prUrl: URL })
  await send({ id: 4, sha: 'bbb' }, { action: 'run', gateKey: key(4), prUrl: URL })
  await send(old, { action: 'run', gateKey: key(2) })
  assert.deepEqual(acted, [3, 4, 2])
})

test('a push that lands while the jobs are read stops a retry sent from the PR’s row', async () => {
  const { ask, data, acted, onRead } = open()
  const pr = { url: URL, sha: 'aaa' } as unknown as Pr
  data.hosts = [{ ...forge(1), prs: [pr] }]
  data.pipes.hosts = [{ ...data.pipes.hosts[0], pipes: [{ ...PIPE, sha: 'aaa' }] }]
  onRead(() => void (data.hosts = [{ ...forge(2), prs: [{ ...pr, sha: 'bbb' }] }]))
  await assert.rejects(async () => ask('POST /v1/pipelines/{pipelineKey}/actions', { params: { pipelineKey: pipeKey(PIPE) }, body: { action: 'retry', jobId: '9', prUrl: URL } }), (err: unknown) => err instanceof Problem && err.type === 'outdated')
  assert.deepEqual(acted, [])
})

test('a retry that waits shows on its job, also once a newer attempt of the run gave that job another id', async () => {
  const { ask, data } = open()
  const run = { ...PIPE, forge: 'gh', host: 'github.com', id: 5, state: 'failed', from: ['mine'], broken: [{ id: '9', name: 'build', stage: '' }] } as unknown as Pipe
  const shown = async (job: object, broken = run.broken) => {
    writeAtomic(join(file('approvals'), 'p1.json'), JSON.stringify({ id: 'p1', kind: 'retry', status: 'scheduled', title: 'Retry build', job }))
    data.pipes.hosts = [{ ...data.pipes.hosts[0], forge: 'gh', host: 'github.com', pipes: [{ ...run, broken }] }]
    const [listed, jobs] = await Promise.all([ask('GET /v1/pipelines', {}), ask('GET /v1/pipelines/{pipelineKey}/jobs', { params: { pipelineKey: pipeKey(run) } })])
    const scheduled = (json: unknown, of: string) => records(rec(json)[of]).map(j => j.scheduled)
    return [scheduled(records(rec(rec(listed).json).pipelines)[0], 'broken'), scheduled(rec(jobs).json, 'jobs')]
  }
  assert.deepEqual(await shown({ id: '9', run_id: 5, name: 'build' }), [['p1'], ['p1']])
  assert.deepEqual(await shown({ id: '2', run_id: 5, name: 'build' }), [['p1'], ['p1']])
  assert.deepEqual(await shown({ id: '2', run_id: 6, name: 'build' }), [[null], [null]], 'another run')
  assert.deepEqual(await shown({ id: '2', run_id: 5, name: 'lint' }), [[null], [null]], 'another job')
  const twins = [{ id: '9', name: 'build', stage: '' }, { id: '10', name: 'build', stage: '' }]
  assert.deepEqual((await shown({ id: '9', run_id: 5, name: 'build' }, twins))[0], ['p1', null])
  assert.deepEqual((await shown({ id: '2', run_id: 5, name: 'build' }, twins))[0], [null, null], 'either could be it')
})
