import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Role } from './ticket-model.ts'
import { Doing, ticketStarts } from './ticket-starts.ts'

const held = () => Promise.withResolvers<boolean>()

test('a start shows from the click, for its own ticket and role only, and a second click sends nothing', async () => {
  const s = ticketStarts()
  const reply = held()
  let sent = 0
  const send = () => (sent++, reply.promise)
  const first = s.run('ENG-1', Role.Work, Doing.Start, send)
  await s.run('ENG-1', Role.Work, Doing.Start, send)
  assert.equal(sent, 1)
  assert.equal(s.doing('ENG-1', Role.Work), 'Starting…')
  assert.equal(s.doing('ENG-1', Role.Review), undefined)
  assert.equal(s.doing('ENG-2', Role.Work), undefined)
  reply.resolve(false)
  await first
})

test('one that failed or threw can be started again at once', async () => {
  const s = ticketStarts()
  await s.run('ENG-1', Role.Work, Doing.Start, () => Promise.resolve(false))
  assert.equal(s.doing('ENG-1', Role.Work), undefined)
  await assert.rejects(s.run('ENG-1', Role.Work, Doing.Reopen, () => Promise.reject(new Error('gone'))), /gone/)
  assert.equal(s.doing('ENG-1', Role.Work), undefined)
})

test('one that started keeps showing until its agent is listed', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const s = ticketStarts()
  await s.run('ENG-1', Role.Work, Doing.Reopen, () => Promise.resolve(true))
  assert.equal(s.doing('ENG-1', Role.Work), 'Reopening…')
  s.listed('ENG-1', Role.Work)
  assert.equal(s.doing('ENG-1', Role.Work), undefined)
})

test('one whose agent never shows up is let go in time, and not the next start', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const s = ticketStarts(1000)
  const start = () => s.run('ENG-1', Role.Work, Doing.Start, () => Promise.resolve(true))
  await start()
  t.mock.timers.tick(999)
  assert.equal(s.doing('ENG-1', Role.Work), 'Starting…')
  s.listed('ENG-1', Role.Work)
  await start()
  t.mock.timers.tick(1)
  assert.equal(s.doing('ENG-1', Role.Work), 'Starting…', 'the first start’s time ran out, not this one’s')
  t.mock.timers.tick(999)
  assert.equal(s.doing('ENG-1', Role.Work), undefined)
})
