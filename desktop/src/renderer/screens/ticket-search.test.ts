import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Searched, inPalette, onBoard } from './ticket-search.ts'

const COLUMNS = [
  { id: '1', name: 'To Do' },
  { id: '2', name: 'In Review' },
]
const TICKETS: Searched[] = [
  { key: 'TB-174', title: 'Retry failed webhooks', column: '1', type: 'story' },
  { key: 'TB-74', title: 'Show refunds', column: '2', type: 'bug', assignee: { name: 'Dana Reyes' } },
]
const found = (q: string) => inPalette(TICKETS, COLUMNS, q).map(t => t.key)

test('the palette finds a ticket by key, title, status, assignee and type, in any case', () => {
  for (const q of ['tb-74', 'REFUNDS', 'in review', 'dana', 'Bug', '  refunds ']) assert.deepEqual(found(q), ['TB-74'], q)
  assert.deepEqual(found('unassigned'), ['TB-174'])
  assert.deepEqual(found('nothing like it'), [])
  assert.deepEqual(found(''), ['TB-174', 'TB-74'])
})

test('a key number puts its own ticket first', () => {
  assert.deepEqual(found('74'), ['TB-74', 'TB-174'])
})

test('the board filter matches key, title, assignee and status, but not type', () => {
  const t = TICKETS[1] as Searched
  for (const q of ['', '74', 'refunds', 'REYES', 'review']) assert.equal(onBoard(t, 'In Review', q), true, q)
  assert.equal(onBoard(t, 'In Review', 'bug'), false)
})
