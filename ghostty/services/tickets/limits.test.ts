// Jira's Retry-After, links kept when two popups write them, and a cached
// board checked whole.
import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { Settings } from '../../settings/catalog.ts'
import { type JiraTracker, type World, readCache, ticketsEffects } from './effects.ts'
import { BOARD, prefsAt } from './fixtures.test.ts'
import { mergeLinks, setBoard, start, waitLeft } from './board.ts'
import { isBoard } from './tracker.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'

const SETTINGS = { 'jira.board': '42', 'jira.team': 'Payments', 'jira.teamId': '', 'jira.cloudId': '', 'tickets.folder': '/work', 'tickets.showDone': false } as unknown as Settings
const ENV = { JIRA_SITE: 'https://acme.atlassian.net', JIRA_EMAIL: 'me@acme.test', JIRA_API_TOKEN: 'secret-token' }
const setup = { env: { JIRA_SITE: true, JIRA_EMAIL: true, JIRA_API_TOKEN: true, JIRA_TOKEN_KIND: false }, board: '42', team: 'Payments', mcp: true, check: { state: 'ok' as const, name: 'Me' } }

function world(dir: string, clock: { now: number }) {
  const calls = { board: 0 }
  const tracker: JiraTracker = {
    id: 'jira',
    base: async () => 'https://acme.atlassian.net',
    me: async () => ({ ok: true, value: { id: 'me-1', name: 'Me' } }),
    board: async () => {
      calls.board++
      return calls.board === 1 ? { ok: false, why: 'limited', err: 'HTTP 429', status: 429, retryAfter: 60 } : { ok: true, value: structuredClone(BOARD) }
    },
    boards: async () => ({ ok: true, value: [] }),
    details: async () => ({ ok: true, value: { description: '', components: [], labels: [] } }),
  }
  const w: World = {
    env: () => ENV,
    envSet: () => setup.env,
    envFile: join(dir, '.env'),
    settings: () => SETTINGS,
    setSetting: () => {},
    tracker: () => tracker,
    run: async () => ({ ok: true, out: '', err: '', exit: 0 }),
    spawn: () => {
      throw new Error('not here')
    },
    agents: () => [],
    go: async () => ({ ok: true, message: '' }),
    claude: () => 'claude',
    plugin: () => true,
    cacheFile: join(dir, 'cache.json'),
    linksFile: join(dir, 'links.json'),
    now: () => clock.now,
    later: () => {},
  }
  return { w, calls }
}

test('a 429 holds every fetch, polled or asked for with R, until its Retry-After is over', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-limits-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const clock = { now: 1_000_000 }
  const { w, calls } = world(dir, clock)
  const s = start(setup, prefsAt('/work'))
  const fx = ticketsEffects(s, { ...w, draw: () => {}, quit: () => {}, outside: () => ({}) as never }, { client: 'c', layout: 'layout-1' })
  await fx.refresh()
  assert.deepEqual([s.fetch.why, s.fetch.retryAfter], ['limited', 60])
  clock.now += 20_000
  await fx.refresh()
  assert.equal(calls.board, 1, 'the poll waits')
  await fx.run({ do: 'refresh' })
  assert.equal(calls.board, 1, 'so does R')
  assert.match(s.note?.text ?? '', /40 s more/)
  clock.now += 41_000
  await fx.refresh()
  assert.equal(calls.board, 2)
  assert.equal(s.fetch.state, 'idle')
})

test('waitLeft: what is left of the wait, 0 for any other failure', () => {
  assert.equal(waitLeft({ state: 'failed', why: 'limited', retryAfter: 10, at: 0 }, 4000), 6000)
  assert.equal(waitLeft({ state: 'failed', why: 'limited', at: 0 }, 31_000), 0, 'no Retry-After waits 30 s')
  assert.equal(waitLeft({ state: 'failed', why: 'failed', at: 0 }, 0), 0)
  assert.equal(waitLeft({ state: 'idle', at: 0 }, 0), 0)
})

test('links another popup wrote since this one read them are kept, and the newer of two wins', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-links-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'links.json')
  const now = 40 * 86_400_000
  assert.deepEqual(
    mergeLinks({ 'PAY-1': { work: { name: 'a', at: now - 5 } }, 'PAY-2': { work: { name: 'old', at: 1 } } }, { 'PAY-1': { work: { name: 'b', at: now }, test: { name: 't', at: now } } }, now - 1000),
    { 'PAY-1': { work: { name: 'b', at: now }, test: { name: 't', at: now } } },
  )
  // Through the effects: the file changes under this popup before it links an agent.
  writeFileSync(file, JSON.stringify({ 'PAY-9': { review: { name: 'theirs', at: now } } }))
  const { w } = world(dir, { now })
  const started: World['spawn'] = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), unref: () => {} })
    setImmediate(() => child.emit('close', 0))
    return child as unknown as ChildProcess
  }
  const s = start(setup, prefsAt('/work'))
  const fx = ticketsEffects(s, { ...w, spawn: started, draw: () => {}, quit: () => {}, outside: () => ({}) as never }, { client: 'c', layout: 'layout-1' })
  fx.load()
  setBoard(s, structuredClone(BOARD), now)
  s.me = { id: 'me-1', name: 'Me' }
  assert.deepEqual(Object.keys(s.links), ['PAY-9'])
  writeFileSync(file, JSON.stringify({ 'PAY-9': { review: { name: 'theirs', at: now } }, 'PAY-7': { work: { name: 'later', at: now } } }))
  const ticket = BOARD.unassigned[0]
  await fx.run({ do: 'start', ticket, role: 'test', fix: false })
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(Object.keys(saved).sort(), ['PAY-7', 'PAY-9', ticket.key].sort(), 'what the other popup wrote is still there')
  assert.ok(s.links['PAY-7'], 'and this popup knows it now')
})

test('a cached board with a broken ticket or column is not drawn', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-cache-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(isBoard(BOARD), true)
  assert.equal(isBoard({ ...BOARD, mine: [{ key: 7 }] }), false)
  assert.equal(isBoard({ ...BOARD, columns: [null] }), false)
  const file = join(dir, 'cache.json')
  writeFileSync(file, JSON.stringify({ boardId: '42', board: { ...BOARD, unassigned: ['PAY-1'] }, fetchedAt: 5 }))
  assert.equal(readCache(file)?.board, null)
  writeFileSync(file, JSON.stringify({ boardId: '42', board: BOARD, fetchedAt: 5 }))
  assert.deepEqual(readCache(file)?.board, BOARD)
})
