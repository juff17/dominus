import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Line, LineKind, RowKind, inlineRows, parseHunks, splitRows } from './diffrows.ts'
import { blockAt, blockText, blocksOf, guessHeight } from './rowblocks.ts'

const line = (text: string): Line => ({ kind: LineKind.Add, o: null, n: 1, text })
const rowOf = (text: string) => ({ kind: RowKind.Line, line: line(text) })
const height = (text: string, cols: number) => guessHeight([rowOf(text)], { from: 0, to: 1 }, cols)

test('the blocks hold every row once, in order', () => {
  for (const n of [0, 1, 40, 41, 4001]) {
    const rows = blocksOf(n).flatMap(({ from, to }, k) => Array.from({ length: to - from }, (_, i) => [from + i, k]))
    assert.deepEqual(rows.map(([row]) => row), Array.from({ length: n }, (_, i) => i))
    for (const [row, k] of rows) assert.equal(blockAt(row), k)
  }
})

test('a line that wraps counts for the lines it takes, a tab as eight columns', () => {
  assert.equal(height('', 80), 20)
  assert.equal(height('x'.repeat(80), 80), 20)
  assert.equal(height('x'.repeat(81), 80), 40)
  assert.equal(height(`\t${'x'.repeat(73)}`, 80), 40)
  assert.equal(height('x'.repeat(500), 0), 20, 'one line each until the width is known')
  const pair = splitRows(parseHunks(`@@ -1 +1 @@\n-short\n+${'x'.repeat(100)}`))
  assert.equal(guessHeight(pair, { from: 1, to: 2 }, 40), 60, 'the longer side decides')
})

test('the text of a block that isn’t drawn is what copying it drawn would give', () => {
  const diff = parseHunks('@@ -1,3 +1,3 @@\n a\n-b\n+B\n c')
  const inline = inlineRows(diff)
  const split = splitRows(diff)
  assert.equal(blockText(inline, { from: 1, to: inline.length }), 'a\nb\nB\nc')
  assert.equal(blockText(split, { from: 1, to: split.length }), 'a\na\nb\nB\nc\nc')
})
