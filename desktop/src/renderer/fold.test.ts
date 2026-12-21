import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canPage, countOf, folded, groupMax } from './fold.ts'

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}` }))
const ids = (r: { shown: readonly { id: string }[] }) => r.shown.map(x => x.id)

test('a group shows its first three and counts the rest as hidden', () => {
  assert.deepEqual(folded(rows(5), undefined, false), { shown: rows(3), hidden: 2 })
})

test('a group of three or fewer hides nothing', () => {
  assert.deepEqual(folded(rows(3), undefined, false), { shown: rows(3), hidden: 0 })
  assert.deepEqual(folded([], undefined, false), { shown: [], hidden: 0 })
})

test('an opened group shows every row', () => {
  assert.deepEqual(folded(rows(6), undefined, true), { shown: rows(6), hidden: 0 })
})

test('the selected agent stays in sight when it would be hidden', () => {
  const r = folded(rows(6), 'a4', false)
  assert.deepEqual(ids(r), ['a0', 'a1', 'a2', 'a4'])
  assert.equal(r.hidden, 2)
  assert.deepEqual(ids(folded(rows(6), 'a1', false)), ['a0', 'a1', 'a2'])
})

test('a group can show more than three at first', () => {
  assert.deepEqual(folded(rows(7), undefined, false, 5), { shown: rows(5), hidden: 2 })
  assert.deepEqual(folded(rows(5), undefined, false, 5), { shown: rows(5), hidden: 0 })
})

test('agent groups show every agent until the limit is turned on', () => {
  assert.deepEqual(folded(rows(60), undefined, false, groupMax(false, 3)), { shown: rows(60), hidden: 0 })
  assert.deepEqual(folded(rows(60), undefined, false, groupMax(undefined, undefined)), { shown: rows(60), hidden: 0 })
  assert.deepEqual(folded(rows(6), undefined, false, groupMax(true, 4)), { shown: rows(4), hidden: 2 })
})

test('a count stops at 200 and gets a plus past it', () => {
  assert.equal(countOf(12), '12')
  assert.equal(countOf(200), '200')
  assert.equal(countOf(201), '200+')
  assert.equal(countOf(4000), '200+')
})

test('a list pages until every row is loaded, or the server gives fewer than asked for', () => {
  const at = (over: object) => canPage({ loaded: 100, total: 250, limit: 100, isWaiting: false, ...over })
  assert.equal(at({}), true)
  assert.equal(at({ loaded: 104 }), true)
  assert.equal(at({ loaded: 250, limit: 300 }), false)
  assert.equal(at({ limit: 200 }), false)
  assert.equal(at({ limit: 200, isWaiting: true }), true)
  assert.equal(at({ loaded: 5000, total: 6000, limit: 5000 }), false, 'dominusd refuses a limit over 5000')
})
