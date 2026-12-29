import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeStarts, inlineRows, noteLine, noteText, parseHunks, splitRows } from './diffrows.ts'

const TWO = `diff --git a/f b/f
--- a/f
+++ b/f
@@ -2,7 +2,7 @@ top()
 2
 3
 4
-5
+five
 6
 7
 8
@@ -17,7 +17,8 @@ low()
 17
 18
 19
-20
+twenty
+twenty-one
 21
 22
 23
`

const lines = Array.from({ length: 30 }, (_, i) => String(i + 1))
const FULL = `@@ -1,30 +1,31 @@\n${lines
  .map(l => (l === '5' ? '-5\n+five' : l === '20' ? '-20\n+twenty\n+twenty-one' : ` ${l}`))
  .join('\n')}\n`

test('hunks number each side, and a binary file says so', () => {
  const p = parseHunks(TWO)
  assert.equal(p.hunks.length, 2)
  assert.deepEqual(p.hunks[0].lines[3], { kind: 'del', o: 5, n: null, text: '5' })
  assert.deepEqual(p.hunks[0].lines[4], { kind: 'add', o: null, n: 5, text: 'five' })
  assert.deepEqual(p.hunks[1].lines[6], { kind: 'ctx', o: 21, n: 22, text: '21' })
  assert.equal(parseHunks('diff --git a/x b/x\nBinary files a/x and b/x differ\n').isBinary, true)
})

test('side by side pairs a run of changes row by row; inline keeps every line', () => {
  const p = parseHunks(TWO)
  const split = splitRows(p)
  assert.deepEqual(
    split.map(r => (r.kind === 'pair' ? `${r.left?.num ?? '_'}|${r.right?.num ?? '_'}` : r.kind)),
    ['gap', 'hunk', '2|2', '3|3', '4|4', '5|5', '6|6', '7|7', '8|8', 'gap', 'hunk', '17|17', '18|18', '19|19', '20|20', '_|21', '21|22', '22|23', '23|24'],
  )
  assert.equal(inlineRows(p).filter(r => r.kind === 'line').length, 8 + 9)
  assert.deepEqual(changeStarts(split), [5, 14])
})

test('the gaps have the same key with three lines of context and with the whole file', () => {
  const short = splitRows(parseHunks(TWO)).filter(r => r.kind === 'gap')
  assert.deepEqual(short, [
    { kind: 'gap', key: 1, count: 1 },
    { kind: 'gap', key: 9, count: 8 },
  ])
  const full = parseHunks(FULL)
  const folded = splitRows(full, true).filter(r => r.kind === 'gap')
  assert.deepEqual(folded, [
    { kind: 'gap', key: 1, count: 1 },
    { kind: 'gap', key: 9, count: 8 },
    { kind: 'gap', key: 25, count: 7 },
  ])
  const opened = inlineRows(full, true, new Set([9]))
  assert.deepEqual(
    opened.filter(r => r.kind === 'gap').map(r => r.kind === 'gap' && r.key),
    [1, 25],
  )
  assert.ok(opened.some(r => r.kind === 'line' && r.line.n === 12))
})

test('notes go on new lines only', () => {
  const split = splitRows(parseHunks(TWO))
  const delOnly = split.find(r => r.kind === 'pair' && r.left && !r.right)
  assert.equal(delOnly, undefined, 'a run with more added lines leaves no removed line alone')
  const added = split.find(r => r.kind === 'pair' && r.right?.num === 21)
  assert.equal(added && noteLine(added)?.n, 21)
  const removed = inlineRows(parseHunks(TWO)).filter(r => r.kind === 'line' && r.line.kind === 'del')
  assert.ok(removed.length > 0)
  assert.deepEqual(removed.map(noteLine), removed.map(() => null))
})

test("a note names the file, the line and how it reads", () => {
  assert.equal(noteText('src/a.ts', 12, '  const x = `y`  ', ' Why not z? '), "About src/a.ts:12 (`const x = 'y'`): Why not z?")
  assert.equal(noteText('a', 1, '', 'Hm'), 'About a:1: Hm')
  assert.match(noteText('a', 1, 'x'.repeat(120), 'n'), /x{79}…`\): n$/)
})

test('a line that looks like a hunk but counts past any real file is no hunk, so no row gets a number that is not one', () => {
  const huge = '9'.repeat(400)
  const { hunks } = parseHunks(`@@ -1 +1 @@\n-a\n+b\n@@ -20 +${huge} @@\n+c`)
  assert.deepEqual(
    hunks.map(h => h.lines.map(l => l.n)),
    [[null, 1, 2]],
  )
})
