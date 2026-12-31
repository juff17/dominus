import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { BgChild } from '../../agents/launch.ts'
import { heldStarts } from '../../agents/holds.ts'
import { startModel as start } from './board.ts'
import { BOARD, fakeWorld, prefsAt, setup, starting } from './fixtures.test.ts'
import { ticketsService } from './service.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'
process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'tickets-settings-')), 'settings.json')
const prefs = prefsAt('/work')

test('an agent refused for an untrusted folder says where to trust it, and a worker and a reviewer of one ticket both wait', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w } = fakeWorld(dir)
  w.start = starting(() => {
    const child = new EventEmitter() as BgChild & EventEmitter
    const stderr = new EventEmitter()
    Object.assign(child, { stdout: new EventEmitter(), stderr, unref: () => {} })
    setImmediate(() => {
      stderr.emit('data', Buffer.from('Workspace not trusted. Run `claude` in /work once and accept the trust prompt, then retry.\n'))
      child.emit('close', 1)
    })
    return child
  }, join(dir, 'home'))
  const s = start(setup, prefs)
  const fx = ticketsService(s, w)
  await fx.refresh()
  const r = await fx.start(BOARD.unassigned[0], 'work', true)
  assert.equal(r.tone, 'bad')
  assert.match(r.message, /^Claude doesn’t trust .+ yet\. Trust it on the Board to start ENG-1 worker: /)
  await fx.start(BOARD.unassigned[0], 'review', true)
  assert.deepEqual(heldStarts.starts().map(h => h.title.split(':')[0]), ['ENG-1 worker', 'ENG-1 reviewer'])
})
