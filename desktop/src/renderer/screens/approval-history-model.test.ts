import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type SettledApproval, historyRows, resultOf, verdictOf, whenOf } from './approval-history-model.ts'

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

const ORDER = ['mr', 'ticket', 'branch'] as const
const pr = (n: number, title = '') => ({ ref: `#${n}`, title, url: `https://github.com/j/d/pull/${n}` })
const ids = (rows: ReturnType<typeof historyRows>, id: string) => rows.find(r => r.e.id === id)?.linked.events.map(e => e.id)

test('rows go by time alone, so one PR comes back each time it was approved', () => {
  const rows = historyRows(
    [
      entry({ id: 'open-79', kind: 'open', settledAt: 10, work: { ...work, mr: pr(79, 'Start in one click') } }),
      entry({ id: 'rebase-79', settledAt: 40, by: 'auto', work: { ...work, mr: pr(79) } }),
      entry({ id: 'open-80', kind: 'open', settledAt: 30, work: { ...work, branch: 'ledger', mr: pr(80, 'Ledger') } }),
    ],
    ORDER,
  )
  assert.deepEqual(rows.map(r => [r.e.id, r.name]), [['rebase-79', '#79 Start in one click'], ['open-80', '#80 Ledger'], ['open-79', '#79 Start in one click']])
  assert.deepEqual(ids(rows, 'open-79'), ['rebase-79', 'open-79'])
})

test('a ticket links its comments and PRs across repos, a branch joins the PR it became', () => {
  const rows = historyRows(
    [
      entry({ id: 'comment', kind: 'jira', settledAt: 50, work: { ...work, repo: '', branch: '', ticket: 'TB-80' } }),
      entry({ id: 'api', settledAt: 40, work: { ...work, branch: 'TB-80-api', ticket: 'TB-80', mr: pr(72, 'API') } }),
      entry({ id: 'web', settledAt: 30, work: { ...work, repo: 'web', branch: 'TB-80-web', ticket: 'TB-80', mr: { ...pr(5, 'Web'), url: 'https://github.com/j/web/pull/5' } } }),
      entry({ id: 'rejected-open', kind: 'open', outcome: 'rejected', settledAt: 20, work: { ...work, branch: 'TB-80-api' } }),
      entry({ id: 'retry', kind: 'retry', settledAt: 10, work: { ...work, branch: 'main', mr: pr(72) } }),
    ],
    ORDER,
  )
  assert.deepEqual(ids(rows, 'comment'), ['comment', 'api', 'web', 'rejected-open', 'retry'])
  const { name, prs } = rows[0].linked
  assert.deepEqual([name, prs.map(p => p.ref)], ['TB-80', ['#72', '#5']])
  assert.deepEqual(rows.map(r => [r.name, r.ticket]), [['TB-80', 'TB-80'], ['#72 API', 'TB-80'], ['#5 Web', 'TB-80'], ['TB-80', 'TB-80'], ['#72 API', 'TB-80']])
})

test('a shared branch links nothing, and an approval with no names joins its session only when that is one piece of work', () => {
  const on = (id: string, n: number, agentId: string) => entry({ id, kind: 'retry', agentId, work: { ...work, branch: 'main', mr: pr(n) } })
  const bare = (id: string, agentId: string | null) => entry({ id, agentId, work: { ...work, repo: '', branch: '', agent: '' } })
  const rows = historyRows([on('a', 1, 's-1'), on('b', 2, 's-2'), on('c', 3, 's-2'), bare('one', 's-1'), bare('many', 's-2'), bare('none', null)], ORDER)
  assert.deepEqual(ids(rows, 'a'), ['a', 'one'])
  assert.deepEqual(ids(rows, 'b'), ['b'])
  assert.deepEqual(ids(rows, 'many'), ['many'])
  assert.deepEqual([ids(rows, 'none'), rows.find(r => r.e.id === 'none')?.name], [['none'], 'Other'])
})

test('one that failed and was tried again is two rows with their own keys', () => {
  const rows = historyRows([entry({ settledAt: 20 }), entry({ settledAt: 10, outcome: 'failed' })], ORDER)
  assert.equal(new Set(rows.map(r => r.key)).size, 2)
})

test('the verdict says who settled it, and a rejection says what did not happen', () => {
  assert.equal(verdictOf({ outcome: 'done', by: 'auto' }), 'Approved by a setting')
  assert.equal(verdictOf({ outcome: 'failed', by: 'user' }), 'Approved by you, then failed')
  assert.equal(verdictOf({ outcome: 'handed', by: 'user' }), 'Approved by you, handed to its session')
  assert.equal(verdictOf({ outcome: 'rejected', by: 'user' }), 'Rejected by you')
  assert.equal(resultOf({ outcome: 'rejected', kind: 'push', message: 'Rejected' }), 'Nothing was pushed.')
  assert.equal(resultOf({ outcome: 'rejected', kind: 'reply', message: 'Rejected' }), 'Nothing was posted.')
  assert.equal(resultOf({ outcome: 'done', kind: 'push', message: 'Pushed 1 commit' }), 'Pushed 1 commit')
})

test('a time names today, then the weekday, then the date', () => {
  const now = new Date(2026, 11, 14, 22, 0).getTime()
  const at = (d: number, h: number) => whenOf(new Date(2026, 11, d, h, 5).getTime(), now, 'en-GB')
  assert.equal(at(14, 9), 'Today 09:05')
  assert.equal(at(13, 23), 'Sun 23:05')
  assert.equal(at(7, 9), '7 Dec 09:05')
})
