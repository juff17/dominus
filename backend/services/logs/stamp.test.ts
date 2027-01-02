import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Cursor, readStamp, splitStamp } from './stamp.ts'

const at = (s: string) => {
  const r = readStamp(s)
  assert.ok(r, s)
  return r
}

test('a stamp splits from its line and keeps nanoseconds and zones', () => {
  assert.deepEqual(splitStamp('2026-12-16T14:40:13.007123456Z  indented'), { stamp: '2026-12-16T14:40:13.007123456Z', text: ' indented' })
  assert.equal(splitStamp('no stamp here'), null)
  assert.equal(at('2026-12-16T14:40:13.5Z').ms, Date.parse('2026-12-16T14:40:13.500Z'))
  assert.equal(at('2026-12-16T15:40:13.5+01:00').order, at('2026-12-16T14:40:13.5Z').order)
  assert.ok(at('2026-12-16T14:40:13.000000002Z').order > at('2026-12-16T14:40:13.000000001Z').order)
})

test('live lines are never dropped, not even twins or ones slightly out of order', () => {
  const c = new Cursor()
  const a = at('2026-12-16T14:40:13.000000002Z')
  assert.equal(c.take(a, 'x'), 0)
  assert.equal(c.take(a, 'x'), 1)
  assert.equal(c.take(at('2026-12-16T14:40:13.000000001Z'), 'y'), 0)
})

test('after a rewind, only lines already seen are dropped', () => {
  const c = new Cursor()
  const s = (n: number) => at(`2026-12-16T14:40:${String(n).padStart(2, '0')}Z`)
  for (const n of [1, 2, 3]) c.take(s(n), `line ${n}`)
  c.take(s(3), 'line 3')
  c.rewind(s(3).ms)
  assert.deepEqual([c.take(s(2), 'line 2'), c.take(s(2), 'missed'), c.take(s(3), 'line 3'), c.take(s(3), 'line 3'), c.take(s(3), 'line 3')], [null, 0, null, null, 2])
  assert.equal(c.take(s(9), 'line 9'), 0)
  assert.equal(c.take(s(9), 'line 9'), 1)
})

test('after the clock was set back, a container’s new lines come through a rewind, and those already seen don’t', () => {
  const s = (hour: number, n: number) => at(`2026-12-16T${hour}:40:${String(n).padStart(2, '0')}Z`)
  const talked = new Cursor()
  talked.take(s(16, 1), 'before')
  assert.equal(talked.take(s(14, 2), 'after'), 0)
  talked.rewind(s(14, 5).ms)
  assert.deepEqual([talked.take(s(14, 2), 'after'), talked.take(s(14, 6), 'restarted')], [null, 0])
  const quiet = new Cursor()
  quiet.take(s(16, 1), 'before')
  quiet.rewind(s(14, 5).ms)
  assert.deepEqual([quiet.take(s(16, 1), 'before'), quiet.take(s(14, 6), 'restarted')], [null, 0])
})
