import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitTabs } from './tabfit.ts'

const WIDE = 687

test('tabs that fit at full size all show, with no list', () => {
  assert.deepEqual(fitTabs(5, 4, 0, WIDE), { first: 0, count: 5, isTight: false })
  assert.deepEqual(fitTabs(12, 3, 0, 0), { first: 0, count: 12, isTight: false })
})

test('tabs that only fit shrunk all show, with the list', () => {
  assert.deepEqual(fitTabs(6, 0, 0, WIDE), { first: 0, count: 6, isTight: true })
})

test('with more tabs than fit, the row moves just enough to hold the shown one', () => {
  assert.deepEqual(fitTabs(30, 0, 0, WIDE), { first: 0, count: 7, isTight: true })
  assert.equal(fitTabs(30, 16, 0, WIDE).first, 10)
  assert.equal(fitTabs(30, 12, 10, WIDE).first, 10)
  assert.equal(fitTabs(30, 4, 10, WIDE).first, 4)
  assert.equal(fitTabs(30, 29, 10, WIDE).first, 23)
})

test('closing tabs at the end leaves no gap, and a narrow row keeps the shown tab', () => {
  assert.equal(fitTabs(12, 11, 23, WIDE).first, 5)
  assert.deepEqual(fitTabs(30, 9, 0, 150), { first: 9, count: 1, isTight: true })
})
