import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { TicketPr } from '../../../../backend/services/tickets/api.ts'
import { type Ended, branchText, checksText, endedLine, fieldDate, lastEnded, nextRole, prLine, saidBy } from './ticket-trail.ts'

const open = (o: Partial<TicketPr> = {}): TicketPr => ({
  url: 'u',
  ref: '#318',
  repo: 'acme/pay',
  title: 't',
  state: 'open',
  at: 1,
  isDraft: false,
  isLive: true,
  pipeline: { state: 'passed', job: '', done: 14, total: 14 },
  reviews: { approvedBy: ['dana'], required: 2, changes: false },
  behind: null,
  hasConflict: false,
  monitors: [],
  ...o,
})

test('an open PR shows its worst fact first', () => {
  assert.equal(prLine(open({ pipeline: { state: 'failed', job: 'lint', done: 3, total: 14 }, reviews: { approvedBy: [], required: 0, changes: true } })).text, '#318 · ✗ lint failed')
  assert.equal(prLine(open({ reviews: { approvedBy: [], required: 0, changes: true } })).text, '#318 · changes asked')
  assert.equal(prLine(open({ pipeline: { state: 'running', job: '', done: 6, total: 14 } })).text, '#318 · ✻ checks 6 of 14')
  assert.equal(prLine(open({ pipeline: { state: 'pending', job: '', done: 0, total: 14 } })).text, '#318 · ○ checks 0 of 14')
  assert.equal(prLine(open({ pipeline: { state: 'pending', job: '', done: 0, total: 0 } })).text, '#318 · ○ checks queued')
  assert.deepEqual(prLine(open({ hasConflict: true })), { text: '#318 · ⚠ conflicts', tone: 'danger' })
  assert.equal(prLine(open({ behind: 3 })).text, '#318 · ↓ 3 behind')
  assert.equal(prLine(open()).text, '#318 · ✓ checks · 1 of 2 approved')
  assert.equal(prLine(open({ reviews: { approvedBy: ['a'], required: 0, changes: false } })).text, '#318 · ✓ checks · 1 approval')
})

test('checks that wait to start have the waiting mark, and running ones the ring', () => {
  assert.equal(checksText({ state: 'pending', job: '', done: 0, total: 14 }).text, '○ queued · 0 of 14')
  assert.equal(checksText({ state: 'running', job: '', done: 6, total: 14 }).text, '✻ running · 6 of 14')
})

test('a merged, closed or unpolled PR says so', () => {
  assert.equal(prLine(open({ state: 'merged' })).text, '#318 merged')
  assert.equal(prLine(open({ state: 'closed' })).text, '#318 closed, not merged')
  assert.equal(prLine(open({ isLive: false })).text, '#318 open')
})

test('the newest ended role leads, and the line says how and when', () => {
  const e = (how: Ended['how'], at: number): Ended => ({ id: 'x', how, at, branch: '', hasFolder: true })
  const last = lastEnded({ work: e('finished', 5), review: e('failed', 9) })
  assert.equal(last?.[0], 'review')
  assert.equal(endedLine('work', e('closed', 5), () => '2d').text, '■ Worker closed 2d ago')
  assert.equal(endedLine('work', e('closed', 0), () => '2d').text, '■ Worker closed')
  assert.equal(lastEnded({}), undefined)
})

test('the branch row says conflicts, how far behind, or up to date', () => {
  assert.equal(branchText(open({ hasConflict: true })).text, '⚠ conflicts')
  assert.equal(branchText(open({ behind: 3 })).text, '3 behind')
  assert.equal(branchText(open()).text, 'up to date')
})

test('the next agent is the one after the last that ran, and none once the reviewer has', () => {
  const ran = (...roles: string[]) => nextRole(r => roles.includes(r))
  assert.deepEqual([ran(), ran('work'), ran('review'), ran('work', 'review')], ['work', 'review', undefined, undefined])
})

test('an agent that needs you shows its question, and any other its recap', () => {
  const last = { who: 'agent' as const, text: 'Which limit?' }
  assert.equal(saidBy({ state: 'needs', recap: 'Added limits', last }), 'Which limit?')
  assert.equal(saidBy({ state: 'done', recap: 'Added limits', last }), 'Added limits')
  assert.equal(saidBy({ state: 'working', last: { who: 'you', text: 'go' } }), '')
})

test('a field’s date is the day Jira gives, west of UTC too, and one that can’t be read is shown as it is', t => {
  const was = process.env.TZ
  t.after(() => {
    if (was === undefined) delete process.env.TZ
    else process.env.TZ = was
  })
  process.env.TZ = 'Pacific/Honolulu'
  assert.equal(fieldDate({ kind: 'date', value: '2027-01-15' }, 'en-US'), 'Jan 15, 2027')
  assert.match(fieldDate({ kind: 'datetime', value: '2027-01-15T12:30:00.000+0000' }, 'en-US'), /^Jan 15, 2027, 2:30/)
  assert.equal(fieldDate({ kind: 'date', value: 'soon' }), 'soon')
})
