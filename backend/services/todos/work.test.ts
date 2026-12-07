import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Settings } from '../../settings/catalog.ts'
import { todoServices } from './work.ts'

const svc = todoServices({ spawn: () => assert.fail('nothing runs'), kill: () => assert.fail('nothing is killed'), isFiler: () => false, settings: () => ({}) as Settings, claude: () => 'claude', node: 'node', todoCli: 'dominus-todo' })

test('what a hand-off says once the agents start, or fail to', () => {
  const a = { title: 'One' }
  const b = { title: 'Two' }
  const said = (r: { tone: string; message: string }) => [r.tone, r.message]
  assert.deepEqual(said(svc.handoffResult([a], [])), ['ok', 'Handed to an agent in the background: One'])
  assert.deepEqual(said(svc.handoffResult([a, b], [])), ['ok', 'Handed 2 todos to agents in the background'])
  assert.deepEqual(said(svc.handoffResult([a], ['Two: dot is gone from disk'])), ['bad', "Started 1; couldn't start Two: dot is gone from disk"])
  assert.deepEqual(said(svc.handoffResult([], ['One: x', 'Two: y'])), ['bad', "couldn't start One: x; Two: y"])
  // Every item deleted before ↵: nothing started and nothing failed.
  assert.deepEqual(said(svc.handoffResult([], [])), ['ok', 'Handed 0 todos to agents in the background'])
  // One that started but wasn't recorded would read as never handed off.
  assert.deepEqual(said(svc.handoffResult([a], [], new Error('EROFS'))), ['bad', 'EROFS'])
})
