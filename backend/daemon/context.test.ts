import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../agents/classify.ts'
import type { Api } from '../server/endpoint.ts'
import type { Module } from '../server/module.ts'
import type { Snapshot } from './snapshot.ts'

const root = mkdtempSync(join(tmpdir(), 'context-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = root
process.env.XDG_STATE_HOME = root
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
process.env.AGENT_HUB_LOG_DIR ??= root
const { logger } = await import('../core/log.ts')
const { createHub } = await import('./context.ts')
const { joined, resource } = await import('../server/module.ts')

const READS: Api = {
  'GET /v1/todos': { id: 'listTodos', scope: 'read', tag: 'Todos', summary: 'All', replies: {}, dependsOn: ['todos'] },
  'GET /v1/agents/{agentId}/chat': { id: 'getChat', scope: 'read', tag: 'Chat', summary: 'The chat', replies: {}, dependsOn: ['chat/{agentId}'] },
  'GET /v1/hub': { id: 'getHub', scope: 'read', tag: 'Hub', summary: 'The Hub', replies: {}, dependsOn: ['hub'] },
}
type World = { agents?: object[]; sendsChanges?: boolean }
const hubWith = (parts: Partial<Module>[], world: World = {}) =>
  createHub({ log: logger('dominusd'), apis: [READS], sendsChanges: () => world.sendsChanges ?? true, modules: () => [joined(...parts)], snapshot: () => ({ at: 1, agents: world.agents ?? [] }) as unknown as Snapshot })
type Heard = { event: string; data: { run: string; seq: number; reads?: string[]; agents?: unknown; lists?: unknown; revs?: Record<string, string> } }
const listen = (hub: ReturnType<typeof hubWith>, takesChanges = true): Heard[] => {
  const heard: Heard[] = []
  hub.subscribe({ send: (event, data) => void heard.push({ event, data: data as Heard['data'] }), close: () => {} }, { takesChanges })
  return heard
}
let todosAt = 0
const todos = { resources: [resource('todos', () => todosAt)] }

test('the first message is the whole state, and each later one has the next number and only what changed', () => {
  const world: World = { agents: [{ id: 'a', title: 'one' }, { id: 'b', title: 'two' }] }
  const hub = hubWith([todos], world)
  const heard = listen(hub)
  hub.publish()
  assert.deepEqual(heard.map(h => h.event), ['snapshot'], 'nothing changed, so nothing is sent')
  world.agents = [{ id: 'a', title: 'one' }, { id: 'b', title: 'renamed' }]
  hub.publish()
  todosAt++
  hub.publish()
  const [first, second, third] = heard
  assert.deepEqual(second.data, { run: first.data.run, seq: first.data.seq + 1, lists: { agents: { set: [{ id: 'b', title: 'renamed' }], n: 2 } }, rest: {}, reads: [] })
  assert.deepEqual(third.data, { run: first.data.run, seq: first.data.seq + 2, lists: {}, rest: {}, reads: ['/v1/todos'] })
})

test('a second window joins at the number the first one is at, and both hear the next change', () => {
  const world: World = { agents: [{ id: 'a' }] }
  const hub = hubWith([], world)
  const one = listen(hub)
  world.agents = [{ id: 'a' }, { id: 'b' }]
  const two = listen(hub)
  assert.deepEqual(one.map(h => h.data.seq), [1, 2])
  assert.deepEqual(two.map(h => [h.event, h.data.seq]), [['snapshot', 2]])
  assert.equal(hub.whole().seq, 2)
})

test('a read said to be out of date is named at once with the next number, and nothing else is looked at', () => {
  let looks = 0
  const hub = hubWith([{ resources: [resource('hub', () => ++looks)] }])
  const heard = listen(hub)
  const older = listen(hub, false)
  const before = looks
  const { run, seq } = heard.at(-1)!.data
  hub.outdated('chat', 'a b')
  assert.deepEqual(heard.at(-1), { event: 'changes', data: { run, seq: seq + 1, lists: {}, rest: {}, reads: ['/v1/agents/a%20b/chat'] } })
  assert.deepEqual([looks, older.length], [before, 1], 'an app from before the numbers asks by itself')
  assert.equal(hub.whole().seq, heard.at(-1)!.data.seq, 'the next number goes on from there')
})

test('with changes switched off, a read said to be out of date sends nothing and takes no number', () => {
  const hub = hubWith([], { sendsChanges: false })
  const heard = listen(hub)
  const { seq } = heard[0].data
  hub.outdated('chat', 'a')
  assert.deepEqual([heard.length, hub.whole().seq], [1, seq])
})

test('with changes switched off, each message is the whole state with its number and the reads that are out of date', () => {
  const world: World = { agents: [{ id: 'a' }], sendsChanges: false }
  const hub = hubWith([todos], world)
  const heard = listen(hub)
  todosAt++
  hub.publish()
  assert.deepEqual(heard.map(h => [h.event, h.data.agents, h.data.reads]), [['snapshot', [{ id: 'a' }], undefined], ['snapshot', [{ id: 'a' }], ['/v1/todos']]])
})

test('an app from before the numbers gets whole states with a version for each read, which another run never repeats', () => {
  const older = () => {
    const hub = hubWith([todos])
    const heard = listen(hub, false)
    todosAt++
    hub.publish()
    return heard
  }
  const [one, two] = [older(), older()]
  assert.deepEqual(one.map(h => h.event), ['snapshot', 'snapshot'])
  const revs = [...one, ...two].map(h => h.data.revs?.['/v1/todos'])
  assert.equal(new Set(revs).size, 4, 'each change and each run gives it another version')
  assert.equal(one[0].data.revs?.['/v1/hub'], one[1].data.revs?.['/v1/hub'], 'a read whose data did not change keeps its version')
})

test('publish survives a resource whose version throws, because a throw from its timer ends dominusd', () => {
  const broken = resource('hub', () => {
    throw new Error('unreadable')
  })
  const hub = hubWith([{ resources: [broken] }, todos])
  const heard = listen(hub)
  const why = 'publish must never throw, because a throw from its timer ends dominusd.'
  assert.doesNotThrow(() => hub.publish(), why)
  hub.setState(null)
  todosAt++
  assert.doesNotThrow(() => hub.publish(), why)
  assert.deepEqual(heard.at(-1)?.data.reads, ['/v1/todos'], 'the other reads are still told')
})

test('an event reaches every module that listens for it, also when one of them fails', () => {
  const heard: string[] = []
  const failing = {
    'agent closed': () => {
      throw new Error('no disk')
    },
  }
  const ctx = hubWith([{ on: [failing] }, { on: [{ 'agent closed': a => heard.push(`one ${a.id}`) }, { 'pr opened': () => heard.push('not this') }] }, { on: [{ 'agent closed': a => heard.push(`two ${a.id}`) }] }])
  ctx.tell('agent closed', { id: 'a1' } as Agent)
  assert.deepEqual(heard, ['one a1', 'two a1'])
})
