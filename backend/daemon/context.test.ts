import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'context-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.XDG_RUNTIME_DIR = root
process.env.XDG_STATE_HOME = root
process.env.AGENT_HUB_SETTINGS = join(root, 'settings.json')
process.env.AGENT_HUB_LOG_DIR ??= root
const { logger } = await import('../core/log.ts')
const { createContext } = await import('./context.ts')

test('each dominusd run gives the same resource its own rev, so a client never keeps the last run’s data under a rev that matches', () => {
  const revOf = () => {
    const ctx = createContext(logger('dominusd'), () => [])
    ctx.resource('/v1/todos', () => ({ items: [] }))
    return ctx.snapshot().revs['/v1/todos']
  }
  assert.notEqual(revOf(), revOf(), 'Each dominusd run must start its resource revs with its own run id, so a client never keeps the last run’s data under a rev that matches.')
})

test('publish survives a resource whose version throws, because a throw from its timer ends dominusd', () => {
  const ctx = createContext(logger('dominusd'), () => [])
  const sent: string[] = []
  ctx.subscribe({ send: event => void sent.push(event), close: () => {} })
  ctx.resource('/v1/broken', () => {
    throw new Error('unreadable')
  })
  ctx.resource('/v1/todos', () => ({ items: [] }))
  sent.length = 0
  const why = 'publish must never throw, because a throw from its timer ends dominusd.'
  assert.doesNotThrow(() => ctx.publish(), why)
  ctx.setState(null)
  assert.doesNotThrow(() => ctx.publish(), why)
  assert.ok(sent.includes('snapshot'), 'the snapshot still goes out')
  assert.ok(ctx.snapshot().revs['/v1/todos'], 'the other resources keep their revs')
})
