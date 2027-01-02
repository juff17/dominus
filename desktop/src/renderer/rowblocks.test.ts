import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Line, LineKind, RowKind, inlineRows, parseHunks, splitRows } from './diffrows.ts'
import { blockText, blocksOf, guessHeight, nextStart, startsOf } from './rowblocks.ts'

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

const CUT = parseHunks('@@ -18,7 +18,7 @@\n c18\n c19\n c20\n-o21\n+n21\n c22\n c23\n c24\n@@ -58,7 +58,8 @@\n c58\n c59\n c60\n+n61\n c61\n-o62\n+n63\n c63\n c64')
const WHOLE = parseHunks(
  `@@ -1,70 +1,71 @@\n${Array.from({ length: 70 }, (_, i) => {
    const n = i + 1
    return n === 21 ? '-o21\n+n21' : n === 61 ? '+n61\n c61' : n === 62 ? '-o62\n+n63' : ` c${n}`
  }).join('\n')}`,
)
const said = (rows: ReturnType<typeof inlineRows> | ReturnType<typeof splitRows>, row: number) => blockText(rows, { from: row, to: row + 1 }).split('\n')[0]

test('the current change is the same one after the whole file opens, and in the other layout, and the keys go on from it', () => {
  const views = [inlineRows(CUT), splitRows(CUT), inlineRows(WHOLE, true, new Set([1])), splitRows(WHOLE, true, new Set([1]))]
  assert.equal(new Set(views.map(rows => startsOf(rows)[1].row)).size, 4, 'the row number is another one in each')
  for (const was of views) {
    const at = startsOf(was)[1].place
    assert.equal(said(was, startsOf(was)[1].row), 'n61')
    for (const rows of views) {
      const now = startsOf(rows)
      const shown = now.find(s => s.place === at)
      assert.equal(shown && said(rows, shown.row), 'n61')
      const [next, before] = [nextStart(now, at, 1), nextStart(now, at, -1)]
      assert.deepEqual([next && said(rows, next.row), before && said(rows, before.row)], ['o62', 'o21'])
    }
  }
})

test('when the current change is gone, the keys go to the one after it and the one before', () => {
  const gone = startsOf(inlineRows(CUT))[1].place
  const left = inlineRows(parseHunks('@@ -18,7 +18,7 @@\n c18\n c19\n c20\n-o21\n+n21\n c22\n c23\n c24\n@@ -59,6 +59,6 @@\n c59\n c60\n c61\n-o62\n+n62\n c63\n c64'))
  const starts = startsOf(left)
  assert.equal(starts.some(s => s.place === gone), false)
  const [next, before] = [nextStart(starts, gone, 1), nextStart(starts, gone, -1)]
  assert.deepEqual([next && said(left, next.row), before && said(left, before.row)], ['o62', 'o21'])
  assert.equal(next && nextStart(starts, next.place, 1), undefined, 'the last change has none after it')
  assert.deepEqual([nextStart(starts, null, 1), nextStart(starts, null, -1)], [starts[0], starts[1]])
})
