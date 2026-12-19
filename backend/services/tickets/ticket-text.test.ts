import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseText, ticketTexts } from './ticket-text.ts'
import { type Result, type TicketText, Why } from './tracker.ts'

const browse = (key: string) => `https://acme.test/browse/${key}`
const TEXT: TicketText = { description: 'd', components: [], labels: [], reporter: '', links: [], comments: [], commentCount: 0 }

test('links read in the direction Jira gives, and comments keep the full count', () => {
  const type = { inward: 'is blocked by', outward: 'blocks' }
  const issue = { fields: { reporter: { displayName: 'Sam' }, issuelinks: [{ type, inwardIssue: { key: 'ENG-2', fields: { summary: 'First', status: { name: 'Done', statusCategory: { key: 'done' } } } } }, { type, outwardIssue: { key: 'ENG-3', fields: {} } }, {}] } }
  const r = parseText(issue, { total: 31, comments: [{ id: '9', author: {}, created: '2026-12-01T10:00:00.000+0000', body: null }] }, browse)
  assert.deepEqual(r.links.map(l => [l.how, l.key, l.isDone, l.url]), [['is blocked by', 'ENG-2', true, browse('ENG-2')], ['blocks', 'ENG-3', false, browse('ENG-3')]])
  assert.deepEqual([r.reporter, r.commentCount, r.comments?.[0].by, r.comments?.[0].at], ['Sam', 31, 'Someone', Date.UTC(2026, 11, 1, 10)])
  assert.equal(parseText(issue, null, browse).comments, null)
})

function reader(answer: () => Result<TicketText>) {
  const clock = { now: 0 }
  const asked: string[] = []
  const tracker = { text: async (key: string) => (asked.push(key), answer()) }
  return { clock, asked, box: { tracker }, make: (box: { tracker: typeof tracker }) => ticketTexts(() => box.tracker, () => clock.now) }
}

test('a ticket is read once a minute, and again when it changed or the login did', async () => {
  const w = reader(() => ({ ok: true, value: TEXT }))
  const read = w.make(w.box)
  await Promise.all([read('ENG-1', 'a'), read('ENG-1', 'a')])
  assert.equal(w.asked.length, 1)
  await read('ENG-1', 'b')
  assert.equal(w.asked.length, 2)
  w.clock.now = 61_000
  await read('ENG-1', 'b')
  assert.equal(w.asked.length, 3)
  w.box.tracker = { ...w.box.tracker }
  await read('ENG-1', 'b')
  assert.equal(w.asked.length, 4)
})

test('a failed read is tried again at once, but a rate limit is waited out', async () => {
  const failed = reader(() => ({ ok: false, why: Why.Failed, err: 'x' }))
  const read = failed.make(failed.box)
  await read('ENG-1', 'a')
  await read('ENG-1', 'a')
  assert.equal(failed.asked.length, 2)
  const limited = reader(() => ({ ok: false, why: Why.Limited, err: 'HTTP 429', retryAfter: 90 }))
  const wait = limited.make(limited.box)
  await wait('ENG-1', 'a')
  limited.clock.now = 80_000
  await wait('ENG-1', 'a')
  assert.equal(limited.asked.length, 1)
  limited.clock.now = 91_000
  await wait('ENG-1', 'a')
  assert.equal(limited.asked.length, 2)
})
