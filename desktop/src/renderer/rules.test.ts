import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addAuthors, moveRule, putRule, removeRule } from './rules.ts'

const USER = /^[a-z0-9_][\w.-]{0,254}(\[bot\])?$/i
const a = { match: { authors: ['alice'] }, action: 'fix' }
const b = { match: { authors: ['bob'] }, action: 'ignore' }

test('moving a rule swaps it with its neighbour, and stops at the ends', () => {
  assert.deepEqual(moveRule([a, b], 1, -1), [b, a])
  assert.deepEqual(moveRule([a, b], 0, -1), [a, b])
  assert.deepEqual(moveRule([a, b], 1, 1), [a, b])
})

test('putting a rule replaces it in place or adds it at the end, keeping fields it does not know', () => {
  const later = { match: { authors: ['alice'], labels: ['docs'] }, action: 'fix', note: 'x' }
  assert.deepEqual(putRule([later, b], 0, ['carol'], 'ask'), [{ match: { authors: ['carol'], labels: ['docs'] }, action: 'ask', note: 'x' }, b])
  assert.deepEqual(putRule([a], 1, ['dan'], 'reply'), [a, { match: { authors: ['dan'] }, action: 'reply' }])
  assert.deepEqual(removeRule([a, b], 0), [b])
})

test('typed usernames split on commas and spaces, drop @ and repeats, and report bad ones', () => {
  assert.deepEqual(addAuthors(['alice'], '@bob, Alice renovate[bot]', USER), { authors: ['alice', 'bob', 'renovate[bot]'], bad: [] })
  assert.deepEqual(addAuthors([], 'ok, no/pe', USER), { authors: ['ok'], bad: ['no/pe'] })
})
