import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inlineRows, parseHunks, splitRows } from './diffrows.ts'
import { type FileReview, type ShownFlag, flagStops, markRows, pendingMarks, reviewState, withMarks, flagIndex, nextFlag } from './flags.ts'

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

const flag = (id: string, start: number | null, end: number | null, isStale = false): ShownFlag => ({ id, start, end, kind: 'auth', why: `why ${id}`, isStale, isReviewed: false })
const review = (r: Partial<FileReview>): FileReview => ({ isChecked: true, flags: [], ...r })
const text = (r: ReturnType<typeof inlineRows>[number]) => (r.kind === 'line' ? r.line.text : r.kind)

test('a flagged range marks its added and deleted lines, with the note before the first', () => {
  const rows = inlineRows(parseHunks(TWO))
  const m = markRows(rows, review({ flags: [flag('a', 5, 5)] }))
  const marked = [...m.cls.keys()].map(i => text(rows[i]))
  assert.deepEqual(marked, ['5', 'five'])
  const [first] = m.cls.keys()
  assert.deepEqual(m.notes.get(first)?.map(f => f.id), ['a'])
})

test('side by side marks the pair, and a stale flag is marked as such', () => {
  const rows = splitRows(parseHunks(TWO))
  const m = markRows(rows, review({ flags: [flag('a', 20, 21, true)] }))
  assert.deepEqual([...m.cls.values()], ['cd-flagged cd-stale', 'cd-flagged cd-stale'])
})

test('a flag on hidden lines notes the gap that hides them, and a whole-file flag sits on top', () => {
  const rows = inlineRows(parseHunks(TWO))
  const m = markRows(rows, review({ flags: [flag('hidden', 12, 13), flag('file', null, null)] }))
  const gap = rows.findIndex(r => r.kind === 'gap' && r.key === 9)
  assert.deepEqual(m.notes.get(gap)?.map(f => f.id), ['hidden'])
  assert.deepEqual(m.notes.get(0)?.map(f => f.id), ['file'])
  assert.equal(m.cls.size, 0)
})

test('no review marks nothing', () => {
  const rows = inlineRows(parseHunks(TWO))
  assert.deepEqual(markRows(rows, undefined), { cls: new Map(), notes: new Map() })
})

test('reviewState tells an unchecked diff from a clean one', () => {
  const clean = [{ review: review({}) }]
  assert.deepEqual(reviewState(null, clean), { kind: 'off' })
  assert.deepEqual(reviewState({ checkedAt: null }, [{ review: review({ isChecked: false }) }]), { kind: 'unchecked' })
  assert.deepEqual(reviewState({ checkedAt: 1 }, clean), { kind: 'clean' })
  assert.deepEqual(reviewState({ checkedAt: 1 }, [{ review: review({ flags: [flag('x', 1, 2)] }) }]), { kind: 'flagged', stops: 1 })
  assert.deepEqual(reviewState({ checkedAt: 1 }, [...clean, { review: review({ isChecked: false }) }]), { kind: 'changed', files: 1, stops: 0 })
})

test('flag stops skip stale flags and follow file order', () => {
  const files = [
    { path: 'lock.json', review: review({}) },
    { path: 'a.ts', review: review({ flags: [flag('1', 1, 1), flag('2', 4, 4, true)] }) },
    { path: 'b.ts', review: review({ flags: [flag('3', 9, 9)] }) },
  ]
  assert.deepEqual(
    flagStops(files).map(s => s.flag.id),
    ['1', '3'],
  )
})

test('a reviewed flag marks its lines as seen', () => {
  const m = markRows(inlineRows(parseHunks(TWO)), review({ flags: [{ ...flag('a', 5, 5), isReviewed: true }] }))
  assert.deepEqual([...m.cls.values()], ['cd-flagged cd-seen', 'cd-flagged cd-seen'])
})

test('a click shows at once, skips stale flags, and is dropped once the server agrees', () => {
  const files = [{ path: 'f', review: review({ flags: [flag('a', 5, 5), flag('old', 6, 6, true)] }) }, { path: 'g' }]
  const marks = { a: true, old: true }
  assert.equal(withMarks(files, {}), files)
  const shown = withMarks(files, marks)
  assert.deepEqual(shown[0].review?.flags.map(f => f.isReviewed), [true, false])
  assert.equal(shown[1], files[1])
  assert.equal(pendingMarks(files, marks), marks)
  assert.deepEqual(pendingMarks(shown, marks), { old: true })
  assert.deepEqual(pendingMarks(shown, { a: false }), { a: false })
})

test('the next flag is the one after the flag on screen, also when flags around it went out of date', () => {
  const spot = (ids: string[], id: string) => ({ id, before: ids.slice(0, ids.indexOf(id)) })
  const all = ['a', 'b', 'c', 'd']
  const go = (ids: string[], was: ReturnType<typeof spot> | null) => [ids[flagIndex(ids, was)], ids[nextFlag(ids, was, 1)], ids[nextFlag(ids, was, -1)]]
  assert.deepEqual(go(all, null), [undefined, 'a', 'd'])
  assert.deepEqual(go(all, spot(all, 'b')), ['b', 'c', 'a'])
  assert.deepEqual(go(all, spot(all, 'd')), ['d', 'a', 'c'], 'around the ends')
  assert.deepEqual(go(['b', 'c', 'd'], spot(all, 'b')), ['b', 'c', 'd'], 'one before it went')
  assert.deepEqual(go(['a', 'c', 'd'], spot(all, 'b')), [undefined, 'c', 'a'], 'it went itself')
  assert.deepEqual(go(['c', 'd'], spot(all, 'b')), [undefined, 'c', 'd'], 'it and the one before it went')
  assert.deepEqual(go(['a'], spot(all, 'd')), [undefined, 'a', 'a'], 'no flag is 4 of 1')
})
