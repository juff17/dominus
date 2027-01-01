import assert from 'node:assert/strict'
import { test } from 'node:test'
import { agentAt, viewOf } from './agentids.ts'

const was = { id: 'a' }
const cleared = { id: 'b', formerIds: ['a'] }
const twice = { id: 'c', formerIds: ['a', 'b'] }
const other = { id: 'x', formerIds: ['w'] }

test('an agent is found by the id it has now and by each one it had before a /clear', () => {
  assert.equal(agentAt([other, cleared], 'b'), cleared)
  assert.equal(agentAt([other, cleared], 'a'), cleared)
  assert.deepEqual(['a', 'b', 'c'].map(id => agentAt([other, twice], id)), [twice, twice, twice])
  assert.equal(agentAt([other], 'a'), undefined)
  assert.equal(agentAt([cleared], undefined), undefined)
  assert.equal(agentAt([cleared], ''), undefined)
})

test('the agent that has an id now wins over one that had it before, in either order', () => {
  const reopened = { id: 'a' }
  assert.equal(agentAt([cleared, reopened], 'a'), reopened)
  assert.equal(agentAt([reopened, cleared], 'a'), reopened)
})

test('a view stays the same one while its agent goes on under a new id, and is another for another agent', () => {
  const first = viewOf(null, was)
  assert.equal(viewOf(first, { ...was }), first)
  const moved = viewOf(first, cleared)
  assert.deepEqual([moved.id, moved.key], ['b', first.key])
  assert.equal(viewOf(moved, twice).key, first.key)
  const reopened = viewOf(moved, { id: 'a' })
  assert.notEqual(reopened.key, first.key, 'the old session opened again is another agent')
  assert.notEqual(viewOf(first, other).key, first.key)
})
