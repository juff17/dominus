import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { BgChild, BgSpawn } from '../../agents/launch.ts'
import type { Settings } from '../../settings/catalog.ts'
import { ticketsService } from './service.ts'
import type { JiraTracker, World } from './ticket-world.ts'
import { readCache } from './files.ts'
import { BOARD, notAsked, prefsAt, starting } from './fixtures.test.ts'
import { mergeLinks, startModel, takeBoard, waitLeft } from './board.ts'
import { isBoard } from '../../clients/jira/tracker.ts'
import { ACCOUNT_EMAIL, SITE_URL } from '../../../tests/fixtures/names.ts'

process.env.AGENT_HUB_PROMPTS = '/nonexistent/prompts'

const SETTINGS = { 'general.coder': 'claude', 'jira.board': '42', 'jira.boardName': 'Payments', 'jira.teamId': '', 'jira.fieldDefaults': [], 'jira.cloudId': '', 'tickets.folder': '/work', 'tickets.showDone': false, 'agents.skill': 'dominus:work', 'tickets.review.skill': 'dominus:check' } as unknown as Settings
const ENV = { JIRA_SITE: SITE_URL, JIRA_EMAIL: ACCOUNT_EMAIL, JIRA_API_TOKEN: 'secret-token' }
const setup = { env: { JIRA_SITE: true, JIRA_EMAIL: true, JIRA_API_TOKEN: true, JIRA_TOKEN_KIND: false }, board: '42', boardName: 'Payments', mcp: true, check: { state: 'ok' as const, name: 'Me' } }

function world(dir: string, clock: { now: number }) {
  const calls = { board: 0 }
  const tracker: JiraTracker = {
    id: 'jira',
    base: async () => SITE_URL,
    me: async () => ({ ok: true, value: { id: 'me-1', name: 'Me' } }),
    board: async () => {
      calls.board++
      return calls.board === 1 ? { ok: false, why: 'limited', err: 'HTTP 429', status: 429, retryAfter: 60 } : { ok: true, value: structuredClone(BOARD) }
    },
    boards: async () => ({ ok: true, value: [] }),
    details: async () => ({ ok: true, value: { description: '', components: [], labels: [] } }),
    text: notAsked,
    standing: notAsked,
    move: async () => ({ ok: true, value: { status: 'In Progress' } }),
    assign: async () => ({ ok: true, value: null }),
  }
  const w: World = {
    env: () => ENV,
    envSet: () => setup.env,
    envFile: join(dir, '.env'),
    settings: () => SETTINGS,
    setSetting: () => {},
    tracker: () => tracker,
    run: async () => ({ ok: true, out: '', err: '', exit: 0 }),
    start: () => {
      throw new Error('not here')
    },
    agents: () => [],
    claude: () => 'claude',
    plugin: () => true,
    skills: () => [],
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
  const s = startModel(setup, prefsAt('/work'))
  const svc = ticketsService(s, w)
  const first = await svc.refresh()
  assert.deepEqual([first.isOk, first.code], [false, 'limited'])
  assert.deepEqual([s.fetch.why, s.fetch.retryAfter], ['limited', 60])
  clock.now += 20_000
  await svc.refresh()
  assert.equal(calls.board, 1, 'the poll waits')
  const asked = await svc.refresh({ fresh: true })
  assert.equal(calls.board, 1, 'so does R')
  assert.equal(asked.tone, 'warn')
  assert.match(asked.message, /40 s more/)
  clock.now += 41_000
  await svc.refresh()
  assert.equal(calls.board, 2)
  assert.equal(s.fetch.state, 'idle')
})

test('waitLeft: what is left of the wait, 0 for any other failure', () => {
  assert.equal(waitLeft({ state: 'failed', why: 'limited', retryAfter: 10, at: 0 }, 4000), 6000)
  assert.equal(waitLeft({ state: 'failed', why: 'limited', at: 0 }, 31_000), 0, 'no Retry-After waits 30 s')
  assert.equal(waitLeft({ state: 'failed', why: 'failed', at: 0 }, 0), 0)
  assert.equal(waitLeft({ state: 'idle', at: 0 }, 0), 0)
})

test('links another process wrote since this one read them are kept, and the newer of two wins', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tickets-links-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'links.json')
  const now = 40 * 86_400_000
  assert.deepEqual(
    mergeLinks({ 'PAY-1': { work: { name: 'a', at: now - 5 } }, 'PAY-2': { work: { name: 'old', at: 1 } } }, { 'PAY-1': { work: { name: 'b', at: now }, review: { name: 't', at: now } } }, now - 1000),
    { 'PAY-1': { work: { name: 'b', at: now }, review: { name: 't', at: now } } },
  )
  assert.deepEqual(
    mergeLinks({ 'PAY-1': { work: { name: 'since', at: now } } }, { 'PAY-1': { work: { name: 'before', at: now + 3_600_000 } } }, now - 1000, () => false, now),
    { 'PAY-1': { work: { name: 'since', at: now } } },
    'the clock was set back between them',
  )
  assert.deepEqual(mergeLinks({ 'PAY-2': { work: { name: 'old', at: 1 } } }, {}, now - 1000, l => l.name === 'old'), { 'PAY-2': { work: { name: 'old', at: 1 } } })
  writeFileSync(file, JSON.stringify({ 'PAY-9': { review: { name: 'theirs', at: now } } }))
  const { w } = world(dir, { now })
  const spawn: BgSpawn = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), unref: () => {} })
    setImmediate(() => child.emit('close', 0))
    return child as unknown as BgChild
  }
  const s = startModel(setup, prefsAt('/work'))
  const svc = ticketsService(s, { ...w, start: starting(spawn) })
  svc.load()
  takeBoard(s, structuredClone(BOARD), now)
  s.me = { id: 'me-1', name: 'Me' }
  assert.deepEqual(Object.keys(s.links), ['PAY-9'])
  writeFileSync(file, JSON.stringify({ 'PAY-9': { review: { name: 'theirs', at: now } }, 'PAY-7': { work: { name: 'later', at: now } } }))
  const ticket = BOARD.unassigned[0]
  assert.equal((await svc.start(ticket, 'review', false, '', '', 'test')).isOk, true)
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(Object.keys(saved).sort(), ['PAY-7', 'PAY-9', ticket.key].sort(), 'what the other process wrote is still there')
  assert.ok(s.links['PAY-7'], 'and this process knows it now')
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
