import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checksHead, checkText, eventCount, eventRows, eventText, foldChecks, pageOf, progressOf, tagLabel, tagTone } from './event-history.ts'
import { Tone } from '../states.ts'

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

const stage = (at: number, text: string) => ({ kind: 'event' as const, key: `k${at}`, at, tag: 'stage', text })
const push = (at: number, text: string) => ({ kind: 'event' as const, key: `k${at}`, at, tag: 'push', text })

test('a progress line reads as checks with their marks, unmarked ones not started', () => {
  assert.deepEqual(progressOf('lint passed for feab753 | quality ✓ · hub (26) ✗ · test ✓ (unit, e2e) · deploy'), [
    { name: 'quality', mark: '✓' },
    { name: 'hub (26)', mark: '✗' },
    { name: 'test', mark: '✓' },
    { name: 'deploy', mark: '' },
  ])
  assert.deepEqual(progressOf('lint passed'), [])
  assert.equal(checkText('lint passed for feab753 | quality ✓'), 'lint passed for feab753')
})

test('check updates in a row for one commit fold into one item, a lone one stays a row', () => {
  const items = foldChecks([
    stage(9, 'unit passed for feab753 | lint ✓ · api ✗ · unit ✓'),
    stage(8, 'api failed for feab753 | lint ✓ · api ✗ · unit ⏳'),
    stage(7, 'lint passed for feab753 | lint ✓ · api ⏳ · unit ⏳'),
    push(6, 'head moved to feab753'),
    stage(5, 'lint passed for 3a91c0e | lint ✓'),
    stage(4, 'lint passed for 1111111 | lint ✓'),
    { ...stage(3, 'api failed for 1111111 | lint ✓ · api ✗'), tag: 'failed' },
  ])
  assert.deepEqual(
    items.map(i => (i.kind === 'checks' ? `checks ${i.sha} ${i.events.length} at ${i.at}` : i.kind === 'event' ? i.text : 'run')),
    ['checks feab753 3 at 9', 'head moved to feab753', 'lint passed for 3a91c0e | lint ✓', 'lint passed for 1111111 | lint ✓', 'api failed for 1111111 | lint ✓ · api ✗'],
  )
  const first = items[0]
  assert.ok(first.kind === 'checks')
  assert.equal(checksHead(first.checks), 'api failed')
})

test('a folded group keeps its key while updates come and old events go, and no other group takes it', () => {
  const keys = (...events: [at: number, tag: string, sha: string][]) =>
    foldChecks(eventRows([{ task: 'a', startedAt: 1, ended: null, events: events.map(([at, tag, sha]) => ({ at, tag, line: `update ${at} for ${sha} | lint ✓` })) }])).flatMap(i => (i.kind === 'checks' ? [i.key] : []))
  const [a1, a2, a3, a4] = [1, 2, 3, 4].map(at => [at, 'stage', 'feab753'] as [number, string, string])
  const [was] = keys(a1, a2)
  assert.deepEqual(keys(a1, a2, a3), [was], 'another update')
  assert.deepEqual(keys(a2, a3, a4), [was], 'the oldest update dropped')
  const later = keys(a1, a2, [5, 'failed', 'feab753'], [6, 'stage', 'feab753'], [7, 'stage', 'feab753'], [8, 'push', '1111111'], [9, 'stage', '1111111'], [10, 'stage', '1111111'])
  assert.equal(later.at(-1), was)
  assert.equal(new Set(later).size, 3)
})

test('a folded group is named for its newest state', () => {
  assert.equal(checksHead(progressOf('x | a ✓ · b ⏳')), 'checks running')
  assert.equal(checksHead(progressOf('x | a ✓ · b')), 'checks running')
  assert.equal(checksHead(progressOf('x | a ✓ · b ⏸')), 'a job waits for you')
  assert.equal(checksHead(progressOf('x | a ✓ · b ⊘')), 'checks canceled')
  assert.equal(checksHead(progressOf('x | a ✓ · b ✓')), 'checks passed')
})

test('a page shows the newest items, counts a fold as one, and never ends on a run divider', () => {
  const rows = eventRows([
    { task: 'a', startedAt: 1, ended: { reason: 'expired', at: 5 }, events: [{ at: 2, tag: 'setup', line: 'watching' }] },
    { task: 'b', startedAt: 6, ended: null, events: [7, 8, 9].map(at => ({ at, tag: 'push', line: `head ${at}` })) },
  ])
  const page = pageOf(foldChecks(rows), 3)
  assert.equal(page.total, 4)
  assert.equal(page.left, 1)
  assert.deepEqual(page.visible.map(r => r.kind), ['event', 'event', 'event'])
  assert.equal(pageOf(foldChecks(rows), 10).visible.length, 5)
  assert.equal(pageOf(foldChecks(rows), 10).left, 0)
})

test('a pipeline event takes the color of its result', () => {
  assert.equal(tagTone('pipeline', 'failed for 9f3c1d2 in 8m, 1 of 4 checks failed: unit'), Tone.Danger)
  assert.equal(tagTone('pipeline', 'passed for 9f3c1d2 in 6m'), Tone.Ok)
  assert.notEqual(tagTone('pipeline', 'canceled for 9f3c1d2'), Tone.Ok)
  assert.equal(tagTone('merged'), Tone.Merged)
})
