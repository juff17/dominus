import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../agents/classify.ts'
import type { Module } from '../server/module.ts'
import type { Snapshot } from '../services/snapshot.ts'

const root = mkdtempSync(join(tmpdir(), 'context-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = root
process.env.XDG_STATE_HOME = root
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
process.env.AGENT_HUB_LOG_DIR ??= root
const { logger } = await import('../core/log.ts')
const { createHub } = await import('./context.ts')
const { joined, resource } = await import('../server/module.ts')

const hubWith = (...parts: Partial<Module>[]) =>
  createHub({ log: logger('dominusd'), modules: () => [joined(...parts)], snapshot: ({ revs }) => ({ agents: [], revs: revs() }) as unknown as Snapshot })
const todos = { resources: [resource('/v1/todos', () => ({ items: [] }))] }

test('each dominusd run gives the same resource its own rev, so a client never keeps the last run’s data under a rev that matches', () => {
  const revOf = () => hubWith(todos).snapshot().revs['/v1/todos']
  assert.notEqual(revOf(), revOf(), 'Each dominusd run must start its resource revs with its own run id, so a client never keeps the last run’s data under a rev that matches.')
})

test('publish survives a resource whose version throws, because a throw from its timer ends dominusd', () => {
  const broken = resource('/v1/broken', () => {
    throw new Error('unreadable')
  })
  const ctx = hubWith({ resources: [broken] }, todos)
  const sent: string[] = []
  ctx.subscribe({ send: event => void sent.push(event), close: () => {} })
  sent.length = 0
  const why = 'publish must never throw, because a throw from its timer ends dominusd.'
  assert.doesNotThrow(() => ctx.publish(), why)
  ctx.setState(null)
  assert.doesNotThrow(() => ctx.publish(), why)
  assert.ok(sent.includes('snapshot'), 'the snapshot still goes out')
  assert.ok(ctx.snapshot().revs['/v1/todos'], 'the other resources keep their revs')
})

test('an event reaches every module that listens for it, also when one of them fails', () => {
  const heard: string[] = []
  const failing = {
    'agent closed': () => {
      throw new Error('no disk')
    },
  }
  const ctx = hubWith({ on: [failing] }, { on: [{ 'agent closed': a => heard.push(`one ${a.id}`) }, { 'pr opened': () => heard.push('not this') }] }, { on: [{ 'agent closed': a => heard.push(`two ${a.id}`) }] })
  ctx.tell('agent closed', { id: 'a1' } as Agent)
  assert.deepEqual(heard, ['one a1', 'two a1'])
})
