import assert from 'node:assert/strict'
import { test } from 'node:test'

import { type Searched, inPalette, onBoard } from './ticket-search.ts'

const COLUMNS = [
  { id: '1', name: 'To Do' },
  { id: '2', name: 'In Review' },
]
const TICKETS: Searched[] = [
  { key: 'AB-174', title: 'Retry failed webhooks', column: '1', type: 'story' },
  { key: 'AB-74', title: 'Show refunds', column: '2', type: 'bug', assignee: { name: 'Dana Reyes' } },
]
const found = (q: string) => inPalette(TICKETS, COLUMNS, q).map(t => t.key)

test('the palette finds a ticket by key, title, status, assignee and type, in any case', () => {
  for (const q of ['ab-74', 'REFUNDS', 'in review', 'dana', 'Bug', '  refunds ']) assert.deepEqual(found(q), ['AB-74'], q)
  assert.deepEqual(found('unassigned'), ['AB-174'])
  assert.deepEqual(found('nothing like it'), [])
  assert.deepEqual(found(''), ['AB-174', 'AB-74'])
})

test('a key number puts its own ticket first', () => {
  assert.deepEqual(found('74'), ['AB-74', 'AB-174'])
})

test('the board filter matches key, title, assignee and status, but not type', () => {
  const t = TICKETS[1] as Searched
  for (const q of ['', '74', 'refunds', 'REYES', 'review']) assert.equal(onBoard(t, 'In Review', q), true, q)
  assert.equal(onBoard(t, 'In Review', 'bug'), false)
})
