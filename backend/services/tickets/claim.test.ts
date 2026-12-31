import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Settings } from '../../settings/catalog.ts'
import { startModel as start } from './board.ts'
import { BOARD, SETTINGS, fakeWorld, prefsAt, setup } from './fixtures.test.ts'
import type { JiraConfig } from '../../clients/jira/jira.ts'
import { ticketsService } from './service.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'

function world(t: { after(fn: () => void): void }, over: Partial<Settings> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { w, spawned } = fakeWorld(dir)
  w.settings = () => ({ ...SETTINGS, ...over })
  const tr = w.tracker({} as JiraConfig)
  const s = start(setup, prefsAt('/work'))
  const prompt = (): string => spawned.at(-1)?.args.at(-1) ?? ''
  return { tr, s, fx: ticketsService(s, w), prompt }
}

test('the hub assigns an unassigned to-do ticket and moves it to the started column before the worker starts', async t => {
  const { tr, s, fx, prompt } = world(t)
  const calls: string[] = []
  tr.assign = async (key, id) => (calls.push(`assign ${key} ${id}`), { ok: true, value: null })
  tr.move = async (key, ids) => (calls.push(`move ${key} ${ids.join(',')}`), { ok: true, value: { status: 'In Progress' } })
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'work', false)
  assert.deepEqual(calls, ['assign ENG-1 me-1', 'move ENG-1 3'])
  assert.ok(prompt().includes('\nStatus: In Progress\n'))
  assert.equal(BOARD.unassigned[0].column, '0', 'the fixture is left alone')
  assert.ok(!prompt().includes("couldn't"))
  await fx.start(BOARD.unassigned[2], 'work', false)
  assert.deepEqual(calls.slice(2), ['assign ENG-3 me-1'], 'a ticket already in progress is not moved')
  await fx.start(BOARD.mine[0], 'work', false)
  await fx.start(BOARD.unassigned[1], 'review', false)
  assert.equal(calls.length, 3, 'nor one already assigned, nor for a reviewer')
  assert.ok(prompt().includes('\nStatus: To Do\n'))
  assert.equal(s.moving['ENG-1'], undefined)
})

test('a ticket someone took or moved while the repo was looked for is not taken or moved back', async t => {
  const { tr, fx, prompt } = world(t, { 'tickets.findRepo': true })
  const calls: string[] = []
  tr.assign = async (key, id) => (calls.push(`assign ${key} ${id}`), { ok: true, value: null })
  tr.move = async (key, ids) => (calls.push(`move ${key} ${ids.join(',')}`), { ok: true, value: { status: 'In Progress' } })
  await fx.refresh()
  const later = structuredClone(BOARD)
  later.unassigned = later.unassigned.filter(x => x.key !== 'ENG-1').map(x => (x.key === 'ENG-2' ? { ...x, column: '2' } : x))
  const { board } = tr
  tr.details = async () => {
    tr.board = async () => ({ ok: true, value: structuredClone(later) })
    await fx.refresh({ fresh: true })
    return { ok: false, why: 'failed', err: 'no answer' }
  }
  await fx.start(BOARD.unassigned[0], 'work', false)
  assert.deepEqual(calls, [])
  tr.board = board
  await fx.refresh({ fresh: true })
  await fx.start(BOARD.unassigned[1], 'work', false)
  assert.deepEqual(calls, ['assign ENG-2 me-1'])
  assert.ok(prompt().includes('\nStatus: In Review\n'))
})

test('a ticket a teammate took since the board was read is left to them, and the user and the worker are told', async t => {
  const { tr, s, fx, prompt } = world(t)
  const calls: string[] = []
  tr.assign = async key => (calls.push(`assign ${key}`), { ok: true, value: null })
  tr.move = async key => (calls.push(`move ${key}`), { ok: true, value: { status: 'In Progress' } })
  await fx.refresh()
  const taken = structuredClone(BOARD)
  taken.unassigned = taken.unassigned.filter(x => x.key !== 'ENG-1')
  tr.board = async () => ({ ok: true, value: structuredClone(taken) })
  tr.standing = async () => ({ ok: true, value: { statusId: '3', assignee: { id: 'other-1', name: 'Robin Vale' } } })
  const r = await fx.start(BOARD.unassigned[0], 'work', false)
  assert.deepEqual([calls, r.isOk, r.tone], [[], true, 'warn'])
  assert.match(r.message, /Robin Vale has the ticket in Jira now/)
  assert.ok(prompt().includes('\nStatus: In Progress\n'))
  assert.match(prompt(), /Note: The ticket is assigned to someone else/)
  await new Promise(done => setImmediate(done))
  assert.equal(s.board?.unassigned.some(x => x.key === 'ENG-1'), false, 'the board is read again')
})

test('a ticket moved on in Jira since the board was read is assigned, not moved back', async t => {
  const { tr, fx, prompt } = world(t)
  const calls: string[] = []
  tr.assign = async key => (calls.push(`assign ${key}`), { ok: true, value: null })
  tr.move = async key => (calls.push(`move ${key}`), { ok: true, value: { status: 'In Progress' } })
  await fx.refresh()
  tr.standing = async () => ({ ok: true, value: { statusId: '4' } })
  assert.equal((await fx.start(BOARD.unassigned[0], 'work', false)).tone, 'ok')
  assert.ok(prompt().includes('\nStatus: In Review\n'))
  tr.standing = async () => ({ ok: true, value: { statusId: 'off the board' } })
  await fx.start(BOARD.unassigned[1], 'work', false)
  assert.deepEqual(calls, ['assign ENG-1', 'assign ENG-2'])
})

test('a ticket Jira can’t be asked about is neither assigned nor moved, and the start says so', async t => {
  const { tr, fx, prompt } = world(t)
  tr.assign = async () => assert.fail('it was assigned blindly')
  tr.move = async () => assert.fail('it was moved blindly')
  await fx.refresh()
  for (const standing of [async () => ({ ok: false, why: 'limited', err: 'HTTP 429' }) as const, async () => Promise.reject(new Error('HTTP 429'))]) {
    tr.standing = standing
    // ast-grep-ignore: await-in-loop
    const r = await fx.start(BOARD.unassigned[0], 'work', false)
    assert.deepEqual([r.isOk, r.tone], [true, 'warn'])
    assert.match(r.message, /wasn’t assigned to you or moved: HTTP 429/)
    assert.match(prompt(), /Note: The hub couldn't read the ticket in the tracker \(HTTP 429\)/)
  }
})

test('a refused assign or move still starts the worker, and the hub tells it so', async t => {
  const { tr, s, fx, prompt } = world(t)
  tr.assign = async () => ({ ok: false, why: 'auth', err: 'HTTP 403' })
  tr.move = async () => ({ ok: false, why: 'failed', err: 'the transition needs Resolution', refused: 'needs-fields', fields: ['Resolution'] })
  await fx.refresh()
  const r = await fx.start(BOARD.unassigned[0], 'work', false)
  assert.equal(r.isOk, true)
  const lines = prompt().split('\n')
  assert.ok(lines.includes('Status: To Do'))
  assert.match(lines.at(-2) ?? '', /^Note: The hub couldn't assign the ticket to the user \(HTTP 403\)/)
  assert.match(lines.at(-1) ?? '', /^Note: The hub couldn't move the ticket to its started column \(.*Resolution/)
  assert.equal(s.board?.unassigned.find(x => x.key === 'ENG-1')?.column, '0')
})

test('a move that throws is a refused move, and a board with no started column says so', async t => {
  const { tr, fx, prompt } = world(t)
  tr.move = async () => {
    throw new Error('socket hang up')
  }
  await fx.refresh()
  await fx.start(BOARD.unassigned[0], 'work', false)
  assert.match(prompt(), /couldn't move the ticket to its started column \(.*socket hang up/)
  const flat = structuredClone(BOARD)
  for (const c of flat.columns) c.started = false
  tr.board = async () => ({ ok: true, value: flat })
  await fx.refresh({ fresh: true })
  await fx.start(flat.unassigned[1], 'work', false)
  assert.match(prompt(), /couldn't move the ticket to its started column \(the board has no started column\)/)
})
