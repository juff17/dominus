import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answersFor, dropAnswers, keepAnswers } from './keptanswers.ts'

const typed = { at: 1, given: [{ picks: [], other: 'Use a real clock', isOther: true }] }

test('answers are kept for the question they were given to, and for no other', () => {
  keepAnswers('a', 'ask-1', typed)
  assert.deepEqual(answersFor('a', 'ask-1'), typed)
  assert.equal(answersFor('a', 'ask-2'), null)
  assert.equal(answersFor('b', 'ask-1'), null)
  keepAnswers('a', 'ask-2', { ...typed, at: 0 })
  assert.equal(answersFor('a', 'ask-1'), null, 'an agent asks one thing at a time')
  dropAnswers('a', 'ask-1')
  assert.equal(answersFor('a', 'ask-2')?.at, 0, 'a late answer to the first leaves the second')
  dropAnswers('a', 'ask-2')
  assert.equal(answersFor('a', 'ask-2'), null)
})
