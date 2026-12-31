import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Word, splitAt, textOf, withSkipped, wordsOf } from './timed.ts'

const said = (text: string, start = 0): Word[] => text.split(' ').map((w, i) => ({ text: w, from: start + i, to: start + i + 1 }))

test('pieces of words are joined, and timed without the silent lead-in or the pause a full stop covers', () => {
  const tokens = { tokens: [' Save', ' set', 't', 'ings', '.'], timestamps: [0.25, 1, 1.25, 1.5, 2], durations: [0.5, 0.25, 0.25, 0.25, 3] }
  assert.deepEqual(wordsOf(tokens, 0.5), [
    { text: 'Save', from: 0, to: 0.25 },
    { text: 'settings.', from: 0.5, to: 1.25 },
  ])
})

test('a stretch the engine skips stays, and new words after it land at once', () => {
  const before = said('look at the settings page and tell me')
  assert.equal(textOf(withSkipped(before, [...said('look at the'), ...said('why', 7)])), 'look at the settings page and tell why')
  assert.equal(textOf(withSkipped(before, [...said('look at the'), ...said('it fails', 8)])), 'look at the settings page and tell me it fails')
  assert.equal(textOf(withSkipped(before, said('me it fails', 7))), 'look at the settings page and tell me it fails')
  assert.equal(textOf(withSkipped(before, [])), textOf(before))
})

test('a newer guess for the same sound wins, however many words it has', () => {
  const number = [...said('port'), { text: '8080.', from: 1, to: 6 }]
  assert.equal(textOf(withSkipped(said('port eight thousand and eighty now'), number)), 'port 8080.')
  assert.equal(textOf(withSkipped(said('look at teh page'), said('Look at the page,'))), 'Look at the page,')
})

test('one or two words that go away are a correction', () => {
  assert.equal(textOf(withSkipped(said('save it uh please'), said('save it'))), 'save it')
})

test('a cut splits words by when they were said, and the rest starts from zero', () => {
  const [start, rest] = splitAt(said('check the logs and the error'), 3)
  assert.equal(textOf(start), 'check the logs')
  assert.deepEqual(rest, said('and the error'))
  assert.deepEqual(splitAt(said('all said'), 9), [said('all said'), []])
})
