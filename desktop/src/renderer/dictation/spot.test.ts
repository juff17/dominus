import assert from 'node:assert/strict'
import { test } from 'node:test'
import { caretAfter, movedSpot, writeAt } from './spot.ts'

test('words land at the cursor with the spaces they need, and typed text stays', () => {
  const r = writeAt('Fix the test. Thanks', { start: 13, text: '' }, 'Run it twice.')
  assert.equal(r.value, 'Fix the test. Run it twice. Thanks')
  assert.equal(writeAt('', { start: 0, text: '' }, 'Hello').value, 'Hello')
  assert.equal(writeAt('a b', { start: 2, text: '' }, 'and').value, 'a and b')
})

test('a newer guess replaces the last one, and hearing nothing puts the text back', () => {
  const typed = 'Fix it now'
  const one = writeAt(typed, { start: 6, text: '' }, 'pleas')
  const two = writeAt(one.value, one.spot, 'please do')
  assert.equal(two.value, 'Fix it please do now')
  assert.equal(writeAt(two.value, two.spot, '').value, typed)
})

test('only dictated words are cut to fit the box, never typed ones', () => {
  assert.equal(writeAt('abcdef', { start: 6, text: '' }, 'ghi', 8).value, 'abcdef g')
  assert.equal(writeAt('abcdef', { start: 6, text: '' }, 'ghi', 4).value, 'abcdef')
})

test('typing before or after the dictated words moves them along', () => {
  const { value, spot } = writeAt('one four', { start: 3, text: '' }, 'two')
  assert.equal(value, 'one two four')
  assert.deepEqual(movedSpot(spot, value, `Oh, ${value}`), { ...spot, start: spot.start + 4 })
  assert.deepEqual(movedSpot(spot, value, `${value} five`), spot)
})

test('typing before any words have landed keeps the typing first', () => {
  assert.deepEqual(movedSpot({ start: 3, text: '' }, 'one', 'one x'), { start: 5, text: '' })
})

test('changing the dictated words, or clearing the box, lets go of them', () => {
  const { value, spot } = writeAt('one', { start: 3, text: '' }, 'two three')
  assert.equal(movedSpot(spot, value, 'one two tree'), null)
  assert.equal(movedSpot(spot, value, ''), null)
})

test('the caret follows the dictated words, and stays put elsewhere', () => {
  const was = { start: 3, text: ' two' }
  const now = { start: 3, text: ' two three' }
  assert.equal(caretAfter(7, was, now), 13)
  assert.equal(caretAfter(1, was, now), 1)
  assert.equal(caretAfter(9, was, now), 15)
})
