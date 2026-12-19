import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EVEN, Fold, MIN_BOTTOM, MIN_TOP, percentOf, savedShare, splitAt, stepped, wholeHeight } from './split-model.ts'

const ROOM = 700
const open = { share: 0.5, fold: Fold.None }

test('what one pane gains the other loses, and neither goes under its least height', () => {
  assert.deepEqual(splitAt(490, ROOM, open), { share: 0.7, fold: Fold.None })
  assert.equal(splitAt(60, ROOM, open).share * ROOM, MIN_TOP)
  assert.equal(Math.round((1 - splitAt(620, ROOM, open).share) * ROOM), MIN_BOTTOM)
})

test('dragging to an edge folds that pane and keeps the share for when it opens', () => {
  assert.deepEqual(splitAt(10, ROOM, open), { share: 0.5, fold: Fold.Top })
  assert.deepEqual(splitAt(690, ROOM, open), { share: 0.5, fold: Fold.Bottom })
})

test('a window too short for both least heights splits evenly, and one with no height changes nothing', () => {
  assert.deepEqual(splitAt(100, 200, open), { share: EVEN, fold: Fold.None })
  assert.equal(splitAt(100, 0, open), open)
})

test('arrow keys move the divider, and open a folded pane only when they point away from it', () => {
  assert.ok(stepped(1, ROOM, open).share > 0.5)
  assert.ok(stepped(-1, ROOM, open).share < 0.5)
  const folded = { share: 0.5, fold: Fold.Top }
  assert.equal(stepped(-1, ROOM, folded), folded)
  assert.deepEqual(stepped(1, ROOM, folded), open)
  assert.deepEqual(stepped(-1, ROOM, { share: 0.5, fold: Fold.Bottom }), open)
})

test('a saved share that makes no sense falls back to where the view starts', () => {
  assert.equal(savedShare('0.3', null), 0.3)
  for (const bad of [null, '', 'x', '0', '1', '-2', 'NaN']) {
    assert.equal(savedShare(bad, EVEN), EVEN)
    assert.equal(savedShare(bad, null), null)
  }
})

test('the divider reads 0 or 100 when a pane is folded', () => {
  assert.equal(percentOf(open), 50)
  assert.equal(percentOf({ share: 0.5, fold: Fold.Top }), 0)
  assert.equal(percentOf({ share: 0.5, fold: Fold.Bottom }), 100)
})

test('a list ends on a whole row, unless that would leave a big hole', () => {
  assert.equal(wholeHeight([24, 48, 72, 96], 80), 72)
  assert.equal(wholeHeight([24, 48], 200), 200)
  assert.equal(wholeHeight([24, 400], 200), 200)
  assert.equal(wholeHeight([300], 200), 200)
  assert.equal(wholeHeight([], 200), 200)
})
