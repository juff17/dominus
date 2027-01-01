import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SettledApproval } from './approval-history-model.ts'
import { type Pages, firstPage, olderPage } from './approval-history-pages.ts'

const entry = (n: number): SettledApproval => ({ id: `p${n}`, kind: 'push', outcome: 'done', by: 'user', proposedAt: n, settledAt: n, title: '', message: '', url: '', body: '', isEdited: false, thread: null, commits: [], agentId: null, work: { repo: '', forge: '', mr: null, ticket: '', branch: '', base: '', worktree: '', agent: '' } })
const page = (total: number, ...ns: number[]) => ({ approvals: ns.map(entry), total })
const shown = (p: Pages): number[] => [...p.rows.values()].map(e => e.settledAt).sort((a, b) => b - a)

test('older pages add to what is shown, each starting after the last entry within the limit, until all are there', () => {
  const first = firstPage(null, '', page(5, 9, 8, 2), 2)
  assert.deepEqual([shown(first), first.end, first.isEnd], [[9, 8, 2], 'p8:8', false])
  const second = olderPage(first, page(5, 7, 6, 2), 2)
  assert.deepEqual([shown(second), second.end, second.isEnd], [[9, 8, 7, 6, 2], 'p6:6', true])
})

test('one that settles meanwhile joins the top and the older pages stay', () => {
  const two = olderPage(firstPage(null, '', page(5, 9, 8), 2), page(5, 7, 6), 2)
  const more = firstPage(two, '', page(6, 10, 9), 2)
  assert.deepEqual([shown(more), more.end, more.total, more.isEnd], [[10, 9, 8, 7, 6], 'p6:6', 6, false])
})

test('another search, a gap or a history that got shorter starts over', () => {
  const was = firstPage(null, '', page(5, 9, 8), 2)
  assert.deepEqual(shown(firstPage(was, 'x', page(5, 9, 3), 2)), [9, 3])
  assert.deepEqual(shown(firstPage(was, '', page(9, 13, 12), 2)), [13, 12])
  assert.deepEqual(shown(firstPage(was, '', page(1, 9), 2)), [9])
})

test('a backend that gives the same page again, or none, ends the list', () => {
  const was = firstPage(null, '', page(5, 9, 8), 2)
  assert.deepEqual([olderPage(was, page(5, 9, 8), 2).isEnd, olderPage(was, page(5), 2).isEnd], [true, true])
})
