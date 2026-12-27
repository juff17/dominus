import assert from 'node:assert/strict'

import { fc, holds } from '../../../tests/property.ts'
import { type InlineRow, type Line, LineKind, RowKind, inlineRows, parseHunks, splitRows } from './diffrows.ts'

const SIGN: Record<LineKind, string> = { ctx: ' ', add: '+', del: '-' }
const line = fc.record({ kind: fc.constantFrom(LineKind.Ctx, LineKind.Ctx, LineKind.Ctx, LineKind.Add, LineKind.Del), text: fc.constantFrom('', 'a', '-- b', '++ c', '@@ -1 +1 @@', 'diff --git a b') }, { noNullPrototype: true })
const lines = fc.array(line, { maxLength: 40 })

type Written = { kind: LineKind; text: string }
const count = (list: readonly Written[], not: LineKind) => list.filter(l => l.kind !== not).length
const diffOf = (list: readonly Written[]): string => ['diff --git a/f b/f', '--- a/f', '+++ b/f', `@@ -1,${count(list, LineKind.Add)} +1,${count(list, LineKind.Del)} @@`, ...list.map(l => SIGN[l.kind] + l.text), ''].join('\n')

holds('every line of a diff is read back with its kind, and each side is numbered from 1 with none missing', fc.property(lines, written => {
  const read = parseHunks(diffOf(written)).hunks.flatMap(h => h.lines)
  assert.deepEqual(read.map(({ kind, text }) => ({ kind, text })), written)
  for (const side of ['o', 'n'] as const) {
    const nums = read.map(l => l[side]).filter(n => n !== null)
    assert.deepEqual(nums, nums.map((_, i) => i + 1))
  }
}))

const shown = (rows: readonly InlineRow[]): Line[] => rows.flatMap(r => (r.kind === RowKind.Line ? [r.line] : []))

holds('folding hides only unchanged lines and counts each one, and opening every fold shows the whole file', fc.property(lines, written => {
  const parsed = parseHunks(diffOf(written))
  const rows = inlineRows(parsed, true)
  const gaps = rows.flatMap(r => (r.kind === RowKind.Gap ? [r] : []))
  assert.equal(shown(rows).length + gaps.reduce((n, g) => n + g.count, 0), written.length)
  assert.deepEqual(shown(rows).filter(l => l.kind !== LineKind.Ctx).length, written.filter(l => l.kind !== LineKind.Ctx).length)
  assert.deepEqual(shown(inlineRows(parsed, true, new Set(gaps.map(g => g.key)))), parsed.hunks.flatMap(h => h.lines))
}))

holds('side by side, the left is the old file and the right is the new one, in order', fc.property(lines, written => {
  const pairs = splitRows(parseHunks(diffOf(written))).flatMap(r => (r.kind === RowKind.Pair ? [r] : []))
  assert.deepEqual(pairs.flatMap(p => (p.left ? [p.left.text] : [])), written.filter(l => l.kind !== LineKind.Add).map(l => l.text))
  assert.deepEqual(pairs.flatMap(p => (p.right ? [p.right.text] : [])), written.filter(l => l.kind !== LineKind.Del).map(l => l.text))
}))
