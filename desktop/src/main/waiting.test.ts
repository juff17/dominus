import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeBetween, cut } from '../../../backend/core/changes.ts'
import { waitingWatch } from './waiting.ts'

type Waits = { needs?: number; proposals?: object[]; untrusted?: object[] }
const state = ({ needs = 0, proposals = [], untrusted = [] }: Waits = {}) => ({ agents: [], families: [], proposals, handed: [{ id: 'h' }], scheduled: [{ id: 's' }], notes: [{ file: 'n' }], untrusted, counts: { needs, proposals: 0, working: 3, done: 2, notes: 1 } })
const change = (was: Waits, now: Waits) => ({ type: 'changes', data: changeBetween(cut(state(was)), cut(state(now))) })

test('an agent that needs you, an approval or a repo to trust is waiting, and nothing else is', () => {
  const says = (w: Waits) => waitingWatch()({ type: 'snapshot', data: state(w) })
  assert.equal(says({}), false)
  assert.equal(says({ needs: 1 }), true)
  assert.equal(says({ proposals: [{ id: 'a' }] }), true)
  assert.equal(says({ untrusted: [{ id: 'a' }] }), true)
})

test('it follows each change dominusd sends, there and back', () => {
  const isWaiting = waitingWatch()
  assert.equal(isWaiting({ type: 'snapshot', data: state() }), false)
  for (const w of [{ needs: 1 }, { proposals: [{ id: 'a' }] }, { untrusted: [{ id: 'a' }] }, { untrusted: [{ id: 'a' }, { id: 'a' }] }]) {
    assert.equal(isWaiting(change({}, w)), true, JSON.stringify(w))
    assert.equal(isWaiting(change(w, {})), false, JSON.stringify(w))
  }
})

test('it keeps its answer through events that say nothing about it', () => {
  const isWaiting = waitingWatch()
  isWaiting({ type: 'snapshot', data: state({ needs: 1, proposals: [{ id: 'a' }] }) })
  assert.equal(isWaiting({ type: 'changes', data: { lists: {}, rest: { at: 5 } } }), true)
  assert.equal(isWaiting({ type: 'connection', data: { isUp: false } }), true)
  assert.equal(isWaiting(change({ needs: 1, proposals: [{ id: 'a' }] }, { needs: 1 })), true)
  assert.equal(isWaiting(change({ needs: 1 }, {})), false)
})
