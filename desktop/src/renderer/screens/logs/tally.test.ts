import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LogLine } from './model.ts'
import { SPAN_MS, Tally, wholeFrom } from './tally-model.ts'

const line = (ref: string, at: number, o: Partial<LogLine> = {}): LogLine => ({ ref, at, place: 'prod/ns/api/a/c', pod: 'a', short: 'a', container: 'c', level: 'info', text: ref, kind: 'line', head: null, ...o })

test('errors and warnings count once each, without the rest of a stack trace, restarts or lines before the span', () => {
  const t = new Tally()
  const lines = [line('a', 10, { level: 'error' }), line('b', 20, { level: 'error' }), line('c', 21, { level: 'error', head: 'b' }), line('d', 30, { level: 'warn' }), line('e', 31, { level: 'warn', kind: 'event' })]
  t.begin(lines)
  t.add(lines)
  assert.deepEqual(t.count(0), { errors: 2, warnings: 1, isShort: false, why: '' })
  assert.deepEqual(t.count(15), { errors: 1, warnings: 1, isShort: false, why: '' })
})

test('the lines are whole only from where the last container starts', () => {
  assert.equal(wholeFrom([line('a', 10), line('b', 90, { place: 'prod/ns/api/b/c' }), line('c', 95)]), 90)
  assert.equal(wholeFrom([]), Number.POSITIVE_INFINITY)
})

test('a span further back than the stream needs a read, and then holds what it found', () => {
  const t = new Tally()
  t.begin([line('z', 1000, { level: 'error' })])
  assert.equal(t.needs(1000), false)
  assert.equal(t.needs(500), true)
  t.read(500, 1010, [line('y', 600, { level: 'error' }), line('z', 1000, { level: 'error' })], null)
  assert.equal(t.needs(500), false)
  assert.equal(t.count(500).errors, 2)
})

test('coming back keeps the count when the stream overlaps it, and reads again when it doesn’t', () => {
  const t = new Tally()
  t.read(0, 1000, [], null)
  t.begin([line('a', 900), line('b', 1100)])
  assert.equal(t.needs(0), false)
  t.begin([line('c', 5000)])
  assert.equal(t.needs(0), true)
  assert.equal(t.needs(5000), false)
})

test('a lost connection makes it read again', () => {
  const t = new Tally()
  t.begin([line('a', 100)])
  t.gap()
  assert.equal(t.needs(200), true)
})

test('a cut read counts as a lower bound until the span passes it', () => {
  const t = new Tally()
  t.read(0, 1000, [line('a', 10, { level: 'error' })], 'It stopped at 20 MB')
  assert.deepEqual(t.count(0), { errors: 1, warnings: 0, isShort: true, why: 'It stopped at 20 MB' })
  assert.equal(t.count(1000).isShort, false)
})

test('it forgets what is older than a day, and keeps only the newest when there are too many', () => {
  const t = new Tally(3)
  t.begin([line('old', 0, { level: 'error' })])
  t.add([line('new', SPAN_MS['1d'] * 2, { level: 'error' })])
  assert.equal(t.count(0).errors, 1)
  const at = SPAN_MS['1d'] * 2
  t.add([1, 2, 3, 4].map(i => line(`n${i}`, at + i, { level: 'warn' })))
  assert.deepEqual([t.count(0).errors, t.count(0).warnings, t.count(0).isShort], [0, 3, true])
  assert.equal(t.count(at + 2).isShort, false)
})
