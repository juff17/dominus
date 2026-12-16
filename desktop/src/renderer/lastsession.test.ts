import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backTo, inListOrder, sessionLeft, settled } from './lastsession.ts'

test('going back to Sessions opens the session that was open when it was left', () => {
  const last = sessionLeft({ screen: 'session', agentId: 'b' }, undefined)
  const still = sessionLeft({ screen: 'todo' }, last)
  assert.deepEqual(backTo({ screen: 'session' }, still), { screen: 'session', agentId: 'b', isReturn: true })
})

test('with nothing open before, Sessions names no session, so the first is picked', () => {
  assert.deepEqual(backTo({ screen: 'session' }, sessionLeft({ screen: 'board' }, undefined)), { screen: 'session' })
})

test('opening a named session, or another screen, ignores the one left open', () => {
  assert.deepEqual(backTo({ screen: 'session', agentId: 'c' }, 'b'), { screen: 'session', agentId: 'c' })
  assert.deepEqual(backTo({ screen: 'monitors' }, 'b'), { screen: 'monitors' })
})

test('a session that is gone on return gives way to the first, once the lookup is done', () => {
  const back = { screen: 'session', agentId: 'b', isReturn: true } as const
  assert.equal(settled(back, 'loading'), null)
  assert.deepEqual(settled(back, 'no'), { isReturn: undefined, agentId: undefined })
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
