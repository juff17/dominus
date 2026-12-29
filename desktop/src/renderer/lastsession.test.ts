import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backTo, inListOrder, nextAfter, sessionLeft, settled } from './lastsession.ts'

test('going back to Sessions opens the session that was open when it was left', () => {
  const last = sessionLeft({ screen: 'session', agentId: 'b' }, undefined)
  const still = sessionLeft({ screen: 'todo' }, last)
  assert.deepEqual(backTo({ screen: 'session' }, still), { screen: 'session', agentId: 'b', isReturn: true })
})

test('going back to Sessions opens the monitor that was open there, not the session opened before it', () => {
  const left = sessionLeft({ screen: 'session', id: 'm' }, { agentId: 'b' })
  const back = backTo({ screen: 'session' }, left)
  assert.deepEqual(back, { screen: 'session', id: 'm', isReturn: true })
  assert.deepEqual(settled(back, 'no'), { isReturn: undefined, agentId: undefined, id: undefined })
  assert.deepEqual(backTo({ screen: 'session', id: 'n' }, left), { screen: 'session', id: 'n' })
})

test('with nothing open before, Sessions names no session, so the first is picked', () => {
  assert.deepEqual(backTo({ screen: 'session' }, sessionLeft({ screen: 'board' }, undefined)), { screen: 'session' })
})

test('opening a named session, or another screen, ignores the one left open', () => {
  assert.deepEqual(backTo({ screen: 'session', agentId: 'c' }, { agentId: 'b' }), { screen: 'session', agentId: 'c' })
  assert.deepEqual(backTo({ screen: 'monitors' }, { agentId: 'b' }), { screen: 'monitors' })
})

test('a session that is gone on return gives way to the first, once the lookup is done', () => {
  const back = { screen: 'session', agentId: 'b', isReturn: true } as const
  assert.equal(settled(back, 'loading'), null)
  assert.deepEqual(settled(back, 'no'), { isReturn: undefined, agentId: undefined, id: undefined })
  assert.deepEqual(settled(back, 'yes'), { isReturn: undefined })
  assert.equal(settled({ screen: 'session', agentId: 'b' }, 'no'), null)
})

test('the first session is the top of the list, not the first the hub reports', () => {
  const agents = [
    { id: 'idle', state: 'idle', lane: 'idle' },
    { id: 'work', state: 'working', lane: 'working' },
    { id: 'watcher', state: 'needs', lane: null },
    { id: 'work2', state: 'working', lane: 'working' },
  ] as const
  assert.deepEqual(
    inListOrder<(typeof agents)[number], 'needs' | 'working' | 'done' | 'idle'>(agents, ['needs', 'working', 'done', 'idle']).map(a => a.id),
    ['watcher', 'work', 'work2', 'idle'],
  )
})

test('closing a session opens the one after it, and closing the last opens the top of the list', () => {
  const [a, b, c] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const list = [a, b, c]
  assert.equal(nextAfter(list, 'a', [b, c]), b)
  assert.equal(nextAfter(list, 'b', [a, c]), c)
  assert.equal(nextAfter(list, 'c', [a, b]), a)
})

test('the session opened after a close is one still in the list, as it is now', () => {
  const [a, b, c] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const now = { id: 'c' }
  assert.equal(nextAfter([a, b, c], 'a', [now]), now)
  assert.equal(nextAfter([a], 'a', [a]), undefined)
  assert.equal(nextAfter([b, c], 'a', [b, c]), b)
})
