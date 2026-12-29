import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type SettledApproval, eventKey, resultOf, timelines, verdictOf, whenOf } from './approval-history-model.ts'

const work = { repo: 'dominus', forge: 'github', mr: null, ticket: '', branch: 'start-note', base: 'main', worktree: '', agent: 'Start note' }
const entry = (over: Partial<SettledApproval>): SettledApproval => ({
  id: 'a',
  kind: 'push',
  outcome: 'done',
  by: 'user',
  proposedAt: 1,
  settledAt: 10,
  title: 'Push',
  message: 'Pushed',
  url: '',
  body: '',
  isEdited: false,
  thread: null,
  commits: [],
  agentId: 's-1',
  work,
  ...over,
})

test('work across repos is one list by its newest approval, a branch joins the PR it became', () => {
  const pr = { ref: '#79', title: 'Start in one click', url: 'https://github.com/j/d/pull/79' }
  const list = timelines(
    [
      entry({ id: 'other', settledAt: 40, work: { ...work, repo: 'payments', branch: 'ledger' } }),
      entry({ id: 'push', settledAt: 50, work: { ...work, mr: pr } }),
      entry({ id: 'rejected-open', settledAt: 20, kind: 'open', outcome: 'rejected' }),
    ],
    ['mr', 'ticket', 'branch'],
  )
  assert.deepEqual(list.map(t => [t.repo, t.name, t.events.map(e => e.id)]), [
    ['dominus', '#79: Start in one click', ['push', 'rejected-open']],
    ['payments', 'ledger', ['other']],
  ])
  assert.deepEqual(list[0].counts, [{ outcome: 'done', n: 1 }, { outcome: 'rejected', n: 1 }])
  assert.notEqual(list[0].key, list[1].key)
})

test('one that failed and was tried again is two events with their own keys', () => {
  const [t] = timelines([entry({ settledAt: 20 }), entry({ settledAt: 10, outcome: 'failed' })], ['mr', 'ticket', 'branch'])
  assert.equal(new Set(t.events.map(eventKey)).size, 2)
})

test('the verdict says who settled it, and a rejection says what did not happen', () => {
  assert.equal(verdictOf({ outcome: 'done', by: 'auto' }), 'Approved by a setting')
  assert.equal(verdictOf({ outcome: 'failed', by: 'user' }), 'Approved by you, then failed')
  assert.equal(verdictOf({ outcome: 'handed', by: 'user' }), 'Approved by you, handed to its session')
  assert.equal(verdictOf({ outcome: 'rejected', by: 'user' }), 'Rejected by you')
  assert.equal(resultOf({ outcome: 'rejected', kind: 'push', message: 'Rejected' }), 'Nothing was pushed.')
  assert.equal(resultOf({ outcome: 'rejected', kind: 'reply', message: 'Rejected' }), 'Nothing was posted.')
  assert.equal(resultOf({ outcome: 'rejected', kind: 'follow', message: 'Rejected' }), 'Its monitor ended instead of watching on.')
  assert.equal(resultOf({ outcome: 'done', kind: 'push', message: 'Pushed 1 commit' }), 'Pushed 1 commit')
})

test('a time names today, then the weekday, then the date', () => {
  const now = new Date(2026, 11, 14, 22, 0).getTime()
  const at = (d: number, h: number) => whenOf(new Date(2026, 11, d, h, 5).getTime(), now, 'en-GB')
  assert.equal(at(14, 9), 'Today 09:05')
  assert.equal(at(13, 23), 'Sun 23:05')
  assert.equal(at(7, 9), '7 Dec 09:05')
})
