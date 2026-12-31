import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { type AskedOf, askRoute } from '../../../tests/ask-route.ts'
import { PROJECT } from '../../../tests/fixtures/names.ts'
import type { Agent } from '../../agents/classify.ts'
import { writeAtomic } from '../../core/json.ts'
import type { Context } from '../../server/context.ts'
import { Problem } from '../../server/http.ts'
import { type Pipe, type PipeHost, pipeKey } from '../../clients/forge/pipelines.ts'
import type { Monitors } from './model.ts'

const dir = mkdtempSync(join(tmpdir(), 'monitor-routes-'))
after(() => rmSync(dir, { recursive: true, force: true }))
process.env.XDG_STATE_HOME = dir
const { attachedFile } = await import('./attach.ts')
const { monitorRoutes } = await import('./routes.ts')

type MonitorsData = Monitors['data']
const PIPE = { forge: 'gl', host: 'gitlab.example.com', project: PROJECT, id: 1, ref: 'main', prRef: '', gates: [], from: [] } as unknown as Pipe
const AGENT = { id: 's1', title: 'monitor #77', state: 'idle', monitors: [] } as unknown as Agent
const forge = (at: number) => ({ forge: 'gh', host: 'github.com', at, ok: true, prs: [] }) as unknown as MonitorsData['hosts'][number]

function open() {
  const seen = { agents: [AGENT], reviews: new Map(), isBehind: false }
  let state = { agents: seen.agents }
  const ctx = { state: () => (state.agents === seen.agents ? state : (state = { agents: seen.agents })), agents: () => seen.agents, publish: () => {}, act: async (_asked: unknown, _name: string, _fields: unknown, work: () => Promise<unknown>) => ({ status: 200, json: await work() }) } as unknown as Context
  const data: MonitorsData = { hosts: [forge(1)], refreshing: false, pipes: { hosts: [{ forge: 'gl', host: PIPE.host, at: 1, ms: 1, ok: true, pipes: [PIPE] } as PipeHost], sources: [], skipped: {}, dismissed: new Set(), refreshing: false, rev: 0 }, attached: {}, checkouts: new Map(), autoWaits: new Map() }
  const cancelled: unknown[] = []
  const m = { data, reviewStates: () => seen.reviews, arePipesBehind: () => seen.isBehind, jobsOf: async () => ({ jobs: [{ id: '9', name: 'build', state: 'running' }], isLive: true }), cancelJob: async (_pipe: Pipe, job?: { id: string }) => (cancelled.push(job?.id ?? 'all'), { isOk: true, message: '' }) } as unknown as Monitors
  const { routes, resources = [] } = monitorRoutes(ctx, m, { retrying: {} as never, closeSession: async () => ({ isOk: true, message: '', tone: 'ok' }) as never })
  const versionOf = (topic: string) => JSON.stringify(resources.find(r => r.topic === topic)?.version())
  const quiet = (topic: string, changes: Record<string, () => void>) =>
    Object.entries(changes).flatMap(([what, change]) => {
      const was = versionOf(topic)
      change()
      return versionOf(topic) === was ? [what] : []
    })
  return { ask: (name: string, asked: AskedOf) => askRoute(routes, name, asked), data, seen, quiet, cancelled }
}

test('everything the monitors and PRs show makes them out of date when it changes', () => {
  const { data, seen, quiet } = open()
  assert.deepEqual(quiet('monitors', {
    'an agent’s state': () => void (seen.agents = [{ ...AGENT, state: 'working' } as Agent]),
    'an agent’s monitor': () => void (seen.agents = [{ ...AGENT, monitors: [{ key: 'k1', state: 'watching' }] } as unknown as Agent]),
    'what the monitor heard': () => void (seen.agents = [{ ...AGENT, monitors: [{ key: 'k1', state: 'watching', event: { at: 2 } }] } as unknown as Agent]),
    'the end of the monitor': () => void (seen.agents = [{ ...AGENT, monitors: [{ key: 'k1', state: 'watching', event: { at: 2 }, ended: { at: 3 } }] } as unknown as Agent]),
    'what is attached': () => writeAtomic(attachedFile(), '{"x":1}'),
    'a new read of the forge': () => void (data.hosts = [forge(2)]),
  }), [])
  assert.deepEqual(quiet('prs', {
    'a read under way': () => void (data.refreshing = true),
    'a new read of the forge': () => void (data.hosts = [forge(3)]),
    'a clone found': () => void data.checkouts.set(PROJECT, '/p'),
    'a monitor that waits to start': () => void data.autoWaits.set('u', 'x'),
    'an agent’s state': () => void (seen.agents = [{ ...AGENT, state: 'done' } as Agent]),
    'a review': () => void seen.reviews.set('u', { state: 'started' }),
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
