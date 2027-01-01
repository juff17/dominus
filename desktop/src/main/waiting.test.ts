import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type State, changeBetween, cut } from '../../../backend/core/changes.ts'
import { waitingWatch } from './waiting.ts'

const none = { needs: 0, proposals: 0, working: 3, done: 2, notes: 1 }
const state = (counts: object = {}, untrusted: object[] = []) => ({ agents: [], families: [], proposals: [], handed: [], scheduled: [], notes: [], untrusted, counts: { ...none, ...counts } })
const change = (was: State, now: State) => ({ type: 'changes', data: changeBetween(cut(was as ReturnType<typeof state>), cut(now as ReturnType<typeof state>)) })

test('an agent that needs you, an approval or a repo to trust is waiting, and nothing else is', () => {
  const says = (s: object) => waitingWatch()({ type: 'snapshot', data: s })
  assert.equal(says(state()), false)
  assert.equal(says(state({ needs: 1 })), true)
  assert.equal(says(state({ proposals: 1 })), true)
  assert.equal(says(state({}, [{ id: 'a' }])), true)
})

test('it follows the changes dominusd sends, and keeps its answer through the others', () => {
  const [calm, asked] = [state(), state({ proposals: 1 })]
  const isWaiting = waitingWatch()
  assert.equal(isWaiting({ type: 'snapshot', data: calm }), false)
  assert.equal(isWaiting(change(calm, asked)), true)
  assert.equal(isWaiting({ type: 'changes', data: { lists: {}, rest: { at: 5 } } }), true)
  assert.equal(isWaiting({ type: 'connection', data: { isUp: false } }), true)
  assert.equal(isWaiting(change(asked, calm)), false)
})

test('repos to trust are counted from a change too', () => {
  const [calm, one, two] = [state(), state({}, [{ id: 'a' }]), state({}, [{ id: 'a' }, { id: 'a' }])]
  const isWaiting = waitingWatch()
  isWaiting({ type: 'snapshot', data: calm })
  assert.equal(isWaiting(change(calm, one)), true)
  assert.equal(isWaiting(change(one, calm)), false)
  assert.equal(isWaiting(change(calm, two)), true)
  assert.equal(isWaiting(change(two, calm)), false)
})
