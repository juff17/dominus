import assert from 'node:assert/strict'
import { test } from 'node:test'
import { historyEntry, isLongSettled, mayBeSent } from './settled.ts'
import type { Stored } from './types.ts'

const DAY = 24 * 3600_000
const PR = { key: 'github.com/jd/gizmo#77', url: '', number: 77, forge: 'github', repo: 'gizmo', ref: '#77' }
const stored = (more: object = {}): Stored => ({ id: 'a', kind: 'reply', status: 'done', at: 1, title: '', key: 'reply:rc:1', session: 's', pr: PR, ...more })

test('the history keeps what a later proposal is compared with, and null for a job it lacks', () => {
  assert.deepEqual(historyEntry(stored({ kind: 'retry', key: 'retry:4', job: { id: 4, name: 'lint' }, claude_session: 's-1', result: { ok: true, auto: true } }), 9), {
    at: 9, pr: PR.key, kind: 'retry', job: 4, name: 'lint', ok: true, auto: true, claude_session: 's-1', place: 'retry:4', isUnsure: false,
  })
  assert.deepEqual(historyEntry(stored({ result: { isForUser: true } }), 9), { at: 9, pr: PR.key, kind: 'reply', job: null, name: null, ok: false, auto: false, claude_session: '', place: 'reply:rc:1', isUnsure: true })
})

test('a comment’s place is the same whatever it says, so a new wording is seen as a second try', () => {
  const placeOf = (key: string) => historyEntry(stored({ key }), 1).place
  assert.deepEqual(['general:0123456789ab', 'comment:src/a.ts:3:0123456789ab', 'reply:rc:0123456789ab', 'general:01234'].map(placeOf), ['general', 'comment:src/a.ts:3', 'reply:rc:0123456789ab', 'general:01234'])
})

test('a post or a job run may have gone out already when the last try at that place on that PR got no clear answer', () => {
  const sent = (more: object = {}) => ({ kind: 'reply', pr: PR.key, place: 'reply:rc:1', ok: false, isUnsure: true, ...more })
  const p = stored({ status: 'pending' })
  assert.equal(mayBeSent(p, [sent()]), true)
  assert.equal(mayBeSent(p, [sent(), sent({ isUnsure: false })]), true, 'a sure failure says nothing about the one before')
  assert.equal(mayBeSent(p, [sent(), sent({ ok: true, isUnsure: false })]), false)
  assert.equal(mayBeSent(p, []), false)
  for (const other of [{ kind: 'resolve' }, { pr: 'github.com/jd/gizmo#78' }, { place: 'reply:rc:2' }]) assert.equal(mayBeSent(p, [sent(other)]), false, JSON.stringify(other))
  const again = (kind: string) => mayBeSent(stored({ kind }), [sent({ kind })])
  assert.deepEqual(['reply', 'comment', 'general', 'resolve', 'jira', 'retry', 'manual', 'deploy', 'push', 'open', 'move'].map(again), [true, true, true, true, true, true, true, true, false, false, false])
})

test('what is over is forgotten a week after it settled, and what can still be tried is kept', () => {
  const old = (more: object, now = 7 * DAY + 11) => isLongSettled(stored({ at: 1, result: { at: 10 }, ...more }), now)
  assert.deepEqual(['done', 'rejected', 'failed', 'pending', 'handed', 'scheduled'].map(status => old({ status })), [true, true, false, false, false, false])
  assert.equal(old({ status: 'failed', result: { at: 10, isFinal: true } }), true)
  assert.equal(old({ status: 'pending', result: { at: 10, isFinal: true } }), false)
  assert.deepEqual([old({}, 7 * DAY + 10), old({ result: {} }, 7 * DAY + 1), old({ result: {} }, 7 * DAY + 2)], [false, false, true])
})
