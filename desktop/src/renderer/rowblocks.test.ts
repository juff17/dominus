import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Line, LineKind, RowKind, inlineRows, parseHunks, splitRows } from './diffrows.ts'
import { blockText, blocksOf, guessHeight } from './rowblocks.ts'

const line = (text: string): Line => ({ kind: LineKind.Add, o: null, n: 1, text })
const rowOf = (text: string) => ({ kind: RowKind.Line, line: line(text) })
const height = (text: string, cols: number) => guessHeight([rowOf(text)], { from: 0, to: 1 }, cols)

const diffOf = (lines: readonly string[]) => parseHunks(`@@ -1,9 +1,9 @@\n${lines.join('\n')}`)
const long = Array.from({ length: 900 }, (_, i) => [` same ${i}`, ...(i % 3 ? [] : [`-old ${i}`, `+new ${i}`])]).flat()
const layouts = { inline: inlineRows, split: splitRows }

for (const [name, rowsOf] of Object.entries(layouts)) {
  test(`${name}: the blocks hold every row once, in order, none long, each row and block with a key of its own`, () => {
    for (const lines of [[], [' one'], long, Array.from({ length: 500 }, (_, i) => `+added ${i}`)]) {
      const rows = rowsOf(diffOf(lines))
      const { keys, blocks } = blocksOf(rows)
      assert.deepEqual(blocks.flatMap(({ from, to }) => Array.from({ length: to - from }, (_, i) => from + i)), [...rows.keys()])
      assert.ok(blocks.every(({ from, to }) => to - from <= 60))
      assert.equal(new Set(keys).size, rows.length)
      assert.equal(new Set(blocks.map(b => b.key)).size, blocks.length)
    }
  })

  test(`${name}: lines added at the top leave every block and row below as it was`, () => {
    const read = (lines: readonly string[]) => {
      const rows = rowsOf(diffOf(lines))
      const { keys, blocks } = blocksOf(rows)
      return new Map(blocks.map(b => [b.key, { text: blockText(rows, b), keys: keys.slice(b.from, b.to) }]))
    }
    const was = read(long)
    const now = read([' same', ...Array.from({ length: 70 }, (_, i) => `+more ${i}`), ...long.slice(1)])
    const below = [...was].filter(([key]) => !key.startsWith('0/'))
    assert.ok(below.length > 20)
    for (const [key, block] of below) assert.deepEqual(now.get(key), block)
  })
}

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
