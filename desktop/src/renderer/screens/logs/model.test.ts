import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Level, type LogLine, envOfLine, fieldTree, hasLines, keyOfRef, lineRows, marksOf, merged, moment, notesOff, pairRows, partsOf, pathOf, placeOf, readQuery, refsIn, sayCut, sayField, termFor, withNotes, withTerm } from './model.ts'
import { PROD } from '../../../../../tests/fixtures/names.ts'

let n = 0
const line = (text: string, o: Partial<LogLine> = {}): LogLine => ({ ref: `L${++n}`, at: n * 1000, place: 'p', pod: 'a-1', short: 'a', container: 'c', level: 'info', text, kind: 'line', head: null, ...o })
const shape = (q = '', o: { off?: Level[]; open?: string[]; hasEvents?: boolean } = {}) => ({ query: readQuery(q).query, off: new Set(o.off ?? []), open: new Set(o.open ?? []), hasEvents: o.hasEvents ?? true })

test('a trace folds under its first line, opens on asking, and follows it through a filter', () => {
  const head = line('TimeoutError: S3', { level: 'error' })
  const lines = [line('fine'), head, line('another pod’s line'), line('  at a', { head: head.ref, level: 'error' }), line('  at b', { head: head.ref, level: 'error' })]
  assert.deepEqual(lineRows(lines, shape()).map(r => (r.kind === 'line' ? [r.line.text, r.more] : [])), [['fine', 0], ['TimeoutError: S3', 2], ['another pod’s line', 0]])
  assert.deepEqual(lineRows(lines, shape('', { open: [head.ref] })).map(r => r.line.text), ['fine', 'TimeoutError: S3', '  at a', '  at b', 'another pod’s line'], 'other pods’ lines stay out of it')
  assert.deepEqual(lineRows(lines, shape('timeout', { open: [head.ref] })).map(r => r.line.text), ['TimeoutError: S3', '  at a', '  at b'])
  assert.deepEqual(lineRows(lines, shape('', { off: ['error'] })).map(r => r.line.text), ['fine', 'another pod’s line'])
  assert.deepEqual(lineRows(lines, shape('"at b"')).map(r => r.line.text), ['  at b'], 'a match inside a trace still shows')
})

test('two streams line up by the second, and nothing is left out', () => {
  const at = (ms: number, text: string) => line(text, { at: ms })
  const left = lineRows([at(1000, 'a1'), at(1200, 'a2'), at(3000, 'a3')], shape())
  const right = lineRows([at(1100, 'b1'), at(2000, 'b2')], shape())
  assert.deepEqual(pairRows(left, right).map(p => [p.left?.line.text ?? null, p.right?.line.text ?? null, p.isFirst]), [['a1', 'b1', true], ['a2', null, false], [null, 'b2', true], ['a3', null, true]])
})

test('two streams with a line out of order still show every line once', () => {
  const at = (ms: number, text: string) => line(text, { at: ms })
  const left = lineRows([at(5000, 'late'), at(2000, 'early')], shape())
  assert.equal(pairRows(left, []).length, 2)
})

test('comments and the box to write one sit under the last line they are about', () => {
  const a = line('a')
  const b = line('b')
  const rows = withNotes(lineRows([a, b], shape()), r => [r.key], [{ id: 'c1', refs: [a.ref] }], b.ref)
  assert.deepEqual(rows.map(r => r.kind), ['line', 'note', 'line', 'draft'])
  const head = line('Error: x', { level: 'error' })
  const tail = line('  at y', { head: head.ref })
  const folded = lineRows([head, tail], shape())
  assert.deepEqual(withNotes(folded, refsIn, [], tail.ref).map(r => r.kind), ['line', 'draft'], 'one about a folded line sits under its first line')
  assert.deepEqual([...notesOff(folded, [{ id: 'c1', refs: [tail.ref] }, { id: 'c2', refs: ['gone'] }])], ['c2'])
})

test('a line, a folded line and a restart are each found by their ref', () => {
  const head = line('Error: x', { level: 'error' })
  const tail = line('  at y', { head: head.ref })
  const restart = line('api restarted', { kind: 'event' })
  const rows = lineRows([head, tail, restart], shape())
  assert.deepEqual([head.ref, tail.ref, restart.ref, 'gone'].map(ref => keyOfRef(rows, ref)), [head.ref, head.ref, restart.ref, null])
})

test('a JSON line reads as its message and then its fields', () => {
  assert.equal(partsOf(line('{"level":"info","msg":"job picked up","job":{"id":"a","scale":4},"ok":true}')).map(p => p.text).join(''), 'job picked up job.id=a job.scale=4 ok=true ')
  assert.equal(partsOf(line('level=warn msg="memory high" mem_mb=497')).map(p => p.text).join(''), 'memory high mem_mb=497 ')
  assert.deepEqual(partsOf(line('tile grid=4x4 done')).map(p => p.tone), ['ink', 'key', 'value', 'ink'])
})

test('what the filter found is marked, longest word first', () => {
  assert.deepEqual(marksOf('TimeoutError: timeout', readQuery('timeout timeouterror').query).filter(m => m.isHit).map(m => m.text), ['TimeoutError', 'timeout'])
  assert.deepEqual(marksOf('x', readQuery('-x').query), [{ text: 'x', isHit: false }])
})

test('the field tree nests as deep as the logs do, groups first', () => {
  const tree = fieldTree([line('{"http":{"request":{"headers":{"host":"a"}},"status":200},"ms":1}'), line('{"http":{"status":502},"ms":9}')])
  assert.deepEqual(tree.map(t => t.name), ['http', 'ms'])
  assert.deepEqual(tree[0]?.children.map(t => [t.name, t.children[0]?.children[0]?.path]), [['request', 'http.request.headers.host'], ['status', undefined]])
  assert.equal(sayField(tree[0]?.children[1] ?? (assert.fail() as never)), '200 (1)   502 (1)')
  const many = fieldTree(Array.from({ length: 10 }, (_, i) => line(`ms=${i}`)))
  assert.equal(many[0] && sayField(many[0]), '0 to 9')
})

test('a field’s value goes into the filter once, quoted when it has spaces', () => {
  assert.equal(termFor('a.b', 'x y'), 'a.b:"x y"')
  assert.equal(withTerm(withTerm('timeout', 'status:502'), 'status:502'), 'timeout status:502')
})

test('paths, queries that do not parse, and merging what came twice', () => {
  const p = ['arn:aws:eks:1:cluster/prod', 'ns']
  assert.deepEqual(pathOf(placeOf(p)), p)
  assert.match(readQuery('/(/').error, /Unterminated group/)
  const a = [line('1', { at: 1 }), line('3', { at: 3 })]
  assert.deepEqual(merged(a, [a[1] as LogLine, line('2', { at: 2 }), line('4', { at: 4 })], 3).map(l => l.text), ['2', '3', '4'])
})

test('a moment names its day only when it is not today', () => {
  const now = new Date(2026, 11, 16, 15).getTime()
  assert.equal(moment(new Date(2026, 11, 16, 9, 5).getTime(), now), '09:05')
  assert.equal(moment(new Date(2026, 11, 14, 9, 5).getTime(), now), 'Mon 09:05')
  assert.equal(moment(new Date(2026, 10, 2, 9, 5).getTime(), now), 'Nov 2 09:05')
})

test('a value picked from the fields finds the line it came from, whatever is in it', () => {
  const values = ['two words', 'say "hi"', 'plain', 'a:b=c']
  for (const value of values) {
    const line = { ref: 'L1', at: 0, place: 'p', pod: 'p', short: 'p', container: 'c', level: 'info' as const, text: JSON.stringify({ msg: 'x', 'app.kubernetes.io/name': value, a: { b: value } }), kind: 'line' as const, head: null }
    for (const path of ['a.b', 'app.kubernetes.io/name']) {
      const { query, error } = readQuery(termFor(path, value))
      assert.equal(error, '')
      assert.deepEqual([query.terms.length, lineRows([line], { query, off: new Set(), open: new Set(), hasEvents: true }).length], [1, 1], termFor(path, value))
    }
  }
})

test('a regex that could hang the window is refused with a reason', () => {
  for (const q of ['/(a+)+$/', '/(x*)*y/', '/(\\d{1,9}){2,}/']) assert.match(readQuery(q).error, /repeat inside a repeat/)
  for (const q of ['/(foo|bar)+/', '/a+b*/', '/\\(a+\\)+/']) assert.equal(readQuery(q).error, '', q)
})

test('a path that can’t be decoded, or ends in a slash, is still a path', () => {
  assert.deepEqual(pathOf('50%/x'), ['50%', 'x'])
  assert.deepEqual(pathOf('local/'), ['local'])
})

test('lines someone is commenting on or has picked stay when older lines are trimmed', () => {
  const lines = Array.from({ length: 6 }, (_, i) => line(String(i), { at: i }))
  const kept = merged(lines.slice(0, 3), lines.slice(3), 3, new Set([lines[1]?.ref ?? '']))
  assert.deepEqual(kept.map(l => l.text), ['1', '3', '4', '5'])
  assert.deepEqual(merged(lines.slice(0, 3), lines.slice(3), 3).map(l => l.text), ['3', '4', '5'])
})

test('a line knows the environment it came from, so a comment goes to that chat', () => {
  assert.equal(envOfLine({ place: 'prod-1/petstore/api/api-1/api' }), PROD)
  assert.equal(envOfLine({ place: 'arn:aws:eks:us-east-1:1:cluster%2Fprod/ns/api' }), 'arn:aws:eks:us-east-1:1:cluster/prod')
})

test('a restart event alone does not count as a line that matches', () => {
  const all = lineRows([line('listening'), line('restarted', { kind: 'event' })], shape('refused'))
  assert.equal(all.length, 1)
  assert.equal(hasLines(all), false)
  assert.equal(hasLines(pairRows(all, [])), false)
  const some = lineRows([line('listening')], shape())
  assert.equal(hasLines(some), true)
  assert.equal(hasLines(pairRows([], some)), true)
})

test('a message about cut-off lines shows a local time, not a UTC stamp', () => {
  const at = new Date(2026, 11, 19, 14, 5)
  const now = new Date(2026, 11, 19, 18, 0).getTime()
  assert.equal(sayCut(`It read only from ${at.toISOString()}. Give from and to for older lines`, now), 'It read only from 14:05. Pick a time range for older lines.')
})
