import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventCount, eventRows, eventText, tagLabel } from './event-history.ts'

const ev = (at: number, line: string) => ({ at, line, tag: line.match(/^\[([a-z-]+)\]/)?.[1] ?? '' })

test('an event shows its tag once: the line drops its own [tag]', () => {
  assert.equal(eventText(ev(1, '[push] head moved to 43f34f4')), 'head moved to 43f34f4')
  assert.equal(eventText(ev(1, 'no tag here')), 'no tag here')
})

test('events run newest first, with a divider where an earlier run ended', () => {
  const rows = eventRows([
    { task: 'a', startedAt: 1, ended: { reason: 'expired', at: 5 }, events: [ev(2, '[setup] watching'), ev(3, '[push] head moved to 9c1e2ab')] },
    { task: 'b', startedAt: 6, ended: null, events: [ev(7, '[push] head moved to 43f34f4'), ev(8, '[stage] lint started')] },
  ])
  assert.deepEqual(
    rows.map(r => (r.kind === 'run' ? `-- run ${r.run} ${r.reason} ${r.at}` : `${r.at} ${r.tag} ${r.text}`)),
    ['8 stage lint started', '7 push head moved to 43f34f4', '-- run 1 expired 5', '3 push head moved to 9c1e2ab', '2 setup watching'],
  )
  assert.equal(eventCount(rows), 4)
})

test('a single run has no divider, and a row with no history falls back to its last event', () => {
  assert.equal(eventRows([{ task: 'a', startedAt: 1, ended: null, events: [ev(2, '[push] x')] }]).filter(r => r.kind === 'run').length, 0)
  assert.deepEqual(
    eventRows([], ev(4, '[comment] @jlee: rename this')).map(r => r.kind === 'event' && r.text),
    ['@jlee: rename this'],
  )
  assert.deepEqual(eventRows([], null), [])
})

test('a stage event reads as a check, other tags show as they are', () => {
  assert.equal(tagLabel('stage'), 'check')
  assert.equal(tagLabel('push'), 'push')
})
