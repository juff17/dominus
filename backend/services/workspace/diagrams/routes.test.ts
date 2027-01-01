import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import type { Agent } from '../../../agents/classify.ts'
import { logger } from '../../../core/log.ts'
import { diagramStore } from './store.ts'
import type { Context } from '../../../server/context.ts'
import { CLOSED_FOR_MS, diagramRoutes, openDiagrams } from './routes.ts'
import { Problem, type Request } from '../../../server/http.ts'

let root: string
let panes: string
const cacheWas = process.env.XDG_CACHE_HOME
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'diagrams-'))
  process.env.XDG_CACHE_HOME = root
  panes = join(root, 'claude-diagram-pane', 'panes')
  mkdirSync(panes, { recursive: true })
})
afterEach(() => {
  if (cacheWas === undefined) delete process.env.XDG_CACHE_HOME
  else process.env.XDG_CACHE_HOME = cacheWas
  rmSync(root, { recursive: true, force: true })
})

const draw = (name: string, session: string | undefined, ...ids: string[]) => {
  const diagrams = ids.map(id => {
    const file = join(panes, '..', `${id}.png`)
    writeFileSync(file, 'png')
    return { id, title: id, file, width: 1, height: 1 }
  })
  writeFileSync(join(panes, name), JSON.stringify({ ...(session ? { session } : {}), diagrams, closes: 1 }))
}

function world(removes = false) {
  const log = logger('test')
  const w = { agents: [] as Agent[], removes, now: 0 }
  let state = { at: 0, agents: w.agents, tabServer: null }
  const store = diagramStore({ dir: join(root, 'kept'), log })
  const ctx = { log, agents: () => w.agents, agent: (id: string) => w.agents.find(a => a.id === id), state: () => state as never }
  const diagrams = openDiagrams(ctx, { find: () => undefined, version: () => '' }, { store, removesOnClose: () => w.removes, now: () => w.now })
  const board = (...agents: Partial<Agent>[]) => {
    w.agents = agents as Agent[]
    state = { at: 0, agents: w.agents, tabServer: null }
  }
  const table = diagramRoutes(ctx as unknown as Context, diagrams)
  const call = async (method: string, path: string, params: Record<string, string> = {}, query = '') => {
    const r = table.routes.find(x => x.method === method && x.path === path)
    assert.ok(r, `${method} ${path}`)
    return (await r.handler({ params, query: new URLSearchParams(query) } as unknown as Request)) as unknown as { status: number; json: { sessions: { id: string; isOpen: boolean; diagrams: { id: string; path: string; at: number }[] }[] } }
  }
  const listed = async () => (await call('GET', '/v1/diagrams')).json.sessions.map(x => [x.id, x.isOpen, x.diagrams.map(d => d.id)])
  const kept = (id: string) => store.session(id)?.diagrams.map(d => d.id) ?? []
  return { w, store, diagrams, board, kept, call, listed }
}

test('diagrams are kept for a session that was already gone, and its ended file goes', () => {
  const { diagrams, kept } = world()
  draw('ended-s1.json', 's1', 'a', 'b')
  diagrams.sync()
  assert.deepEqual(kept('s1'), ['a', 'b'])
  assert.ok(!existsSync(join(panes, 'ended-s1.json')))
})

test('a file that names no session waits for the agent it belongs to', () => {
  const { diagrams, board, kept, store } = world()
  draw('job-j1.json', undefined, 'a')
  diagrams.sync()
  assert.deepEqual(kept('s1'), [])
  board({ id: 's1', jobId: 'j1', title: 'Fix login', pane: null })
  diagrams.sync()
  assert.deepEqual(kept('s1'), ['a'])
  board({ id: 's1', jobId: 'j1', title: 'Fix the login', pane: null })
  diagrams.sync()
  assert.equal(store.session('s1')?.title, 'Fix the login')
})

test('a picture outside the mod’s folder is never copied', () => {
  const { diagrams, kept } = world()
  const secret = join(root, 'secret.png')
  writeFileSync(secret, 'x')
  writeFileSync(join(panes, 'job-j1.json'), JSON.stringify({ session: 's1', diagrams: [{ title: 'Sly', file: secret, width: 1, height: 1 }] }))
  diagrams.sync()
  assert.deepEqual(kept('s1'), [])
})

test('a session whose diagrams can’t be saved doesn’t stop the next one’s', () => {
  const { diagrams, kept } = world()
  mkdirSync(join(root, 'kept'), { recursive: true })
  writeFileSync(join(root, 'kept', 's1'), 'in the way')
  draw('job-j1.json', 's1', 'a')
  draw('job-j2.json', 's2', 'b')
  diagrams.sync()
  assert.deepEqual(kept('s1'), [])
  assert.deepEqual(kept('s2'), ['b'])
})

test('with the setting on, a closed session’s diagrams go after a while and stay gone, an open one’s stay', () => {
  const { w, diagrams, board, kept } = world(true)
  board({ id: 's2', jobId: 'j2', title: 'Open', pane: null })
  draw('job-j1.json', 's1', 'a')
  draw('job-j2.json', 's2', 'b')
  diagrams.sync()
  w.now = CLOSED_FOR_MS - 1
  diagrams.sync()
  assert.deepEqual(kept('s1'), ['a'])
  w.now = CLOSED_FOR_MS
  diagrams.sync()
  assert.deepEqual(kept('s1'), [])
  assert.deepEqual(kept('s2'), ['b'])
  draw('job-j1.json', 's1', 'a')
  diagrams.sync()
  assert.deepEqual(kept('s1'), [])
})

test('a session missing from the board for a while keeps its diagrams once it is back, because jobs are listed late after a start and a scan can miss one', () => {
  const { w, diagrams, board, kept } = world(true)
  draw('job-j1.json', 's1', 'a')
  diagrams.sync()
  w.now = CLOSED_FOR_MS - 1
  board({ id: 's1', jobId: 'j1', title: 'Back', pane: null })
  diagrams.sync()
  board()
  w.now = CLOSED_FOR_MS
  diagrams.sync()
  assert.deepEqual(kept('s1'), ['a'])
})

test('the app is told of a new, rewritten or closed diagram at the next look, and of nothing when none changed', () => {
  const { w, diagrams, board } = world()
  w.now = Date.now() + 1000
  board({ id: 's1', jobId: 'j1', title: 'Open', pane: null })
  draw('job-j1.json', 's1', 'a')
  draw('job-old.json', 's0', 'z')
  let was = diagrams.paneChanges()
  const isTold = () => {
    const now = diagrams.paneChanges()
    const told = now !== was
    was = now
    return told
  }
  assert.equal(isTold(), false)
  draw('job-j1.json', 's1', 'a', 'b')
  assert.equal(isTold(), true, 'written in place')
  draw('job-j2.json', 's2', 'c')
  assert.equal(isTold(), true, 'a file of an agent not on the board yet')
  mkdirSync(join(panes, 'job-j1.closed'))
  assert.equal(isTold(), true)
  writeFileSync(join(panes, 'job-j1.closed', 'a'), '')
  assert.equal(isTold(), true)
  w.now += 10_000
  assert.equal(isTold(), false)
})

test('a diagram added in place to an open agent’s file is kept at the next sync', () => {
  const { w, diagrams, board, kept } = world()
  w.now = Date.now() + 1000
  board({ id: 's1', jobId: 'j1', title: 'Open', pane: null })
  draw('job-j1.json', 's1', 'a')
  diagrams.sync()
  draw('job-j1.json', 's1', 'a', 'b')
  diagrams.sync()
  assert.deepEqual(kept('s1'), ['a', 'b'])
})

const ONE = '/v1/agents/{agentId}/diagrams/{diagramId}'

test('open sessions are listed first, then closed ones, the last drawn first', async () => {
  const { w, diagrams, board, listed } = world()
  board({ id: 's3', jobId: 'j3', title: 'Open', pane: null })
  draw('ended-s1.json', 's1', '1700000000000-a')
  draw('ended-s2.json', 's2', '1800000000000-b')
  draw('job-j3.json', 's3', '1600000000000-c')
  diagrams.sync()
  assert.deepEqual(await listed(), [['s3', true, ['1600000000000-c']], ['s2', false, ['1800000000000-b']], ['s1', false, ['1700000000000-a']]])
  w.removes = true
  assert.deepEqual(await listed(), [['s3', true, ['1600000000000-c']]])
})

test('each diagram says when it was drawn, kept or not yet, so the newest can be found across sessions', async () => {
  const { w, diagrams, board, call } = world()
  board({ id: 's3', jobId: 'j3', title: 'Open', pane: null })
  draw('ended-s1.json', 's1', '1700000000000-a')
  w.now = 5
  diagrams.sync()
  draw('job-j3.json', 's3', '1600000000000-c', 'odd')
  const at = async () => (await call('GET', '/v1/diagrams')).json.sessions.map(x => x.diagrams.map(d => d.at))
  assert.deepEqual(await at(), [[1600000000000, 0], [1700000000000]])
})

test('one session’s diagrams can be asked for alone, open or closed, and one with none lists nothing', async () => {
  const { diagrams, board, call } = world()
  board({ id: 's3', jobId: 'j3', title: 'Open', pane: null })
  draw('ended-s1.json', 's1', 'a')
  draw('job-j3.json', 's3', 'c')
  diagrams.sync()
  const of = async (id: string) => (await call('GET', '/v1/diagrams', {}, `agentId=${id}`)).json.sessions.map(x => [x.id, x.diagrams.map(d => d.id)])
  assert.deepEqual([await of('s3'), await of('s1'), await of('nobody')], [[['s3', ['c']]], [['s1', ['a']]], []])
})

test('a diagram shows before it is kept, once, and one removed stays out though the mod lists it again', async () => {
  const { diagrams, board, call, listed } = world()
  board({ id: 's1', jobId: 'j1', title: 'Open', pane: null })
  draw('job-j1.json', 's1', 'a', 'b')
  assert.deepEqual(await listed(), [['s1', true, ['a', 'b']]])
  diagrams.sync()
  assert.deepEqual(await listed(), [['s1', true, ['a', 'b']]])
  assert.equal((await call('DELETE', ONE, { agentId: 's1', diagramId: 'a' })).status, 204)
  assert.deepEqual(await listed(), [['s1', true, ['b']]])
  rmSync(join(panes, 'job-j1.closed'), { recursive: true })
  draw('job-j1.json', 's1', 'a', 'b')
  diagrams.sync()
  assert.deepEqual(await listed(), [['s1', true, ['b']]])
})

test('only a PNG or SVG in the mod’s own folder is served or kept, because agents can write the pane file that names it', async () => {
  const why = 'A diagram outside the mod’s folder, or one that is not a PNG or SVG, was served or kept. The pane file that names it can be written by agents, so serve only PNG or SVG files from the mod’s own folder.'
  const { diagrams, board, call, kept } = world()
  board({ id: 's1', jobId: 'j1', title: 'Open', pane: null })
  const outside = join(root, 'secret.png')
  const text = join(panes, '..', 'note.txt')
  const drawn = join(panes, '..', 'ok.png')
  for (const f of [outside, text, drawn]) writeFileSync(f, 'x')
  const listed = [outside, text, drawn].map(file => ({ title: 'Drawn', file, width: 1, height: 1 }))
  writeFileSync(join(panes, 'job-j1.json'), JSON.stringify({ session: 's1', diagrams: listed }))
  const image = (diagramId: string) => call('GET', `${ONE}/image`, { agentId: 's1', diagramId })
  assert.equal((await image('ok')).status, 200, why)
  for (const id of ['secret', 'note']) await assert.rejects(image(id), (e: unknown) => e instanceof Problem && e.status === 404, why)
  diagrams.sync()
  assert.deepEqual(kept('s1'), ['ok'], why)
})

test('a closed session’s diagram is served from the kept copy and can be removed', async () => {
  const { diagrams, call, listed } = world()
  draw('ended-s1.json', 's1', 'a')
  diagrams.sync()
  rmSync(join(panes, '..', 'a.png'))
  assert.equal((await call('GET', `${ONE}/image`, { agentId: 's1', diagramId: 'a' })).status, 200)
  assert.equal((await call('DELETE', ONE, { agentId: 's1', diagramId: 'a' })).status, 204)
  assert.deepEqual(await listed(), [])
  await assert.rejects(call('GET', `${ONE}/image`, { agentId: 's1', diagramId: 'a' }))
})

test('a /clear leaves an agent its diagrams: they are listed under it, can be removed there, and are not cleaned up as a closed session’s', async () => {
  const { w, diagrams, board, kept, call, listed } = world()
  board({ id: 's1', jobId: 'j1', title: 'Fix login', pane: null })
  draw('job-j1.json', 's1', 'a', 'b')
  diagrams.sync()
  board({ id: 's2', jobId: 'j1', title: 'Fix login', pane: null, formerIds: ['s1'] })
  assert.deepEqual(await listed(), [['s2', true, ['a', 'b']]])
  await call('DELETE', '/v1/agents/{agentId}/diagrams/{diagramId}', { agentId: 's2', diagramId: 'a' })
  assert.deepEqual([await listed(), kept('s1')], [[['s2', true, ['b']]], ['b']])
  w.removes = true
  diagrams.sync()
  w.now = CLOSED_FOR_MS
  diagrams.sync()
  assert.deepEqual(kept('s1'), ['b'])
  board({ id: 's2', jobId: 'j1', title: 'Fix login', pane: null }, { id: 's1', jobId: 'j2', title: 'Fix login', pane: null })
  assert.deepEqual(await listed(), [['s1', true, ['b']]], 'reopened from Past')
})
