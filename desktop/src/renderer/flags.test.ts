import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inlineRows, parseHunks, splitRows } from './diffrows.ts'
import { type FileReview, type ShownFlag, flagStops, markRows, pendingMarks, reviewState, splitApart, withMarks } from './flags.ts'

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
const review = (r: Partial<FileReview>): FileReview => ({ isChecked: true, flags: [], apart: [], ...r })
const text = (r: ReturnType<typeof markRows>['rows'][number]) => (r.kind === 'line' ? r.line.text : r.kind)

test('a flagged range marks its added and deleted lines, with the note before the first', () => {
  const rows = inlineRows(parseHunks(TWO))
  const m = markRows(rows, review({ flags: [flag('a', 5, 5)] }), new Set())
  const marked = [...m.cls.keys()].map(i => text(m.rows[i]))
  assert.deepEqual(marked, ['5', 'five'])
  const [first] = m.cls.keys()
  assert.deepEqual(m.notes.get(first)?.map(f => f.id), ['a'])
})

test('side by side marks the pair, and a stale flag is marked as such', () => {
  const rows = splitRows(parseHunks(TWO))
  const m = markRows(rows, review({ flags: [flag('a', 20, 21, true)] }), new Set())
  assert.deepEqual([...m.cls.values()], ['cd-flagged cd-stale', 'cd-flagged cd-stale'])
})

test('a flag on hidden lines notes the gap that hides them, and a whole-file flag sits on top', () => {
  const rows = inlineRows(parseHunks(TWO))
  const m = markRows(rows, review({ flags: [flag('hidden', 12, 13), flag('file', null, null)] }), new Set())
  const gap = m.rows.findIndex(r => r.kind === 'gap' && r.key === 9)
  assert.deepEqual(m.notes.get(gap)?.map(f => f.id), ['hidden'])
  assert.deepEqual(m.notes.get(0)?.map(f => f.id), ['file'])
  assert.equal(m.cls.size, 0)
})

test('set-apart lines fold into one row until opened, and never hide a flagged line', () => {
  const rows = inlineRows(parseHunks(TWO))
  const apart = [{ start: 17, end: 19, why: 'Imports only' }]
  const shut = markRows(rows, review({ apart }), new Set())
  const fold = shut.rows.find(r => r.kind === 'fold')
  assert.deepEqual(fold, { kind: 'fold', key: 0, count: 3, why: 'Imports only' })
  assert.equal(shut.rows.length, rows.length - 2)
  assert.equal(markRows(rows, review({ apart }), new Set([0])).rows.length, rows.length)
  const both = markRows(rows, review({ apart, flags: [flag('a', 18, 18)] }), new Set())
  assert.deepEqual(
    both.rows.filter(r => r.kind === 'fold').map(r => (r.kind === 'fold' ? r.count : 0)),
    [1, 1],
  )
})

test('no review leaves the rows as they are', () => {
  const rows = inlineRows(parseHunks(TWO))
  assert.deepEqual(markRows(rows, undefined, new Set()).rows, rows)
})

test('reviewState tells an unchecked diff from a clean one', () => {
  const clean = [{ review: review({}) }]
  assert.deepEqual(reviewState(null, clean), { kind: 'off' })
  assert.deepEqual(reviewState({ checkedAt: null }, [{ review: review({ isChecked: false }) }]), { kind: 'unchecked' })
  assert.deepEqual(reviewState({ checkedAt: 1 }, clean), { kind: 'clean' })
  assert.deepEqual(reviewState({ checkedAt: 1 }, [{ review: review({ flags: [flag('x', 1, 2)] }) }]), { kind: 'flagged', stops: 1 })
  assert.deepEqual(reviewState({ checkedAt: 1 }, [...clean, { review: review({ isChecked: false }) }]), { kind: 'changed', files: 1, stops: 0 })
})

test('flag stops skip stale flags and follow file order; whole set-apart files go last', () => {
  const files = [
    { path: 'lock.json', review: review({ apart: [{ start: null, end: null, why: 'Lockfile' }] }) },
    { path: 'a.ts', review: review({ flags: [flag('1', 1, 1), flag('2', 4, 4, true)] }) },
    { path: 'b.ts', review: review({ flags: [flag('3', 9, 9)] }) },
  ]
  assert.deepEqual(
    flagStops(files).map(s => s.flag.id),
    ['1', '3'],
  )
  const { main, apart } = splitApart(files)
  assert.deepEqual(
    main.map(f => f.path),
    ['a.ts', 'b.ts'],
  )
  assert.deepEqual(
    apart.map(f => f.path),
    ['lock.json'],
  )
})

test('a reviewed flag marks its lines as seen', () => {
  const m = markRows(inlineRows(parseHunks(TWO)), review({ flags: [{ ...flag('a', 5, 5), isReviewed: true }] }), new Set())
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
