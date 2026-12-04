// Each test hands the popup's effects a fake world, dominusd's API included,
// so nothing real is fetched, started or opened.
import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import type { Agent } from '../../agents/classify.ts'
import type { ApiReply } from '../../core/api.ts'
import { type TicketsState, start } from '../../services/tickets/board.ts'
import type { TicketsView } from '../../services/tickets/client.ts'
import { BOARD, prefsAt } from '../../services/tickets/fixtures.test.ts'
import { type World, ticketsEffects } from './effects.ts'

const SETUP = { env: { JIRA_SITE: true, JIRA_EMAIL: true, JIRA_API_TOKEN: true, JIRA_TOKEN_KIND: false }, board: '42', team: 'Payments', mcp: true, check: { state: 'ok' as const, name: 'Me' } }
const LINKS = { 'ENG-3': { work: { name: 'ENG-3-retry', at: 5 } } }

const view = (more: Partial<TicketsView> = {}): TicketsView => ({
  missing: [],
  setup: { ...SETUP, envFile: '/home/me/.env' },
  fetch: { state: 'idle', at: 7 },
  fetchedAt: 7,
  me: { id: 'me-1', name: 'Me' },
  showDone: true,
  board: { id: BOARD.id, name: BOARD.name, sprint: BOARD.sprint, next: null, others: BOARD.others, columns: BOARD.columns },
  links: LINKS,
  tickets: [...BOARD.unassigned.map(x => ({ ...x, lane: 'unassigned' as const, agents: {} })), ...BOARD.mine.map(x => ({ ...x, lane: 'mine' as const, agents: {} }))],
  ...more,
})

type Answer = (body: Record<string, unknown>, q: URLSearchParams) => ApiReply | Promise<ApiReply>
const result = (isOk: boolean, message: string, tone = isOk ? 'ok' : 'bad'): ApiReply => ({ status: 200, body: { isOk, tone, message } })

function fake(answer: Record<string, Answer> = {}) {
  const api: { method: string; path: string; query: string; body: Record<string, unknown> }[] = []
  const calls: unknown[][] = []
  const routes: Record<string, Answer> = {
    'GET /v1/tickets': () => ({ status: 200, body: view() }),
    'POST /v1/tickets/refresh': () => result(true, ''),
    'GET /v1/tickets/boards': (_, q) => ({ status: 200, body: { boards: [{ id: '7', name: `${q.get('q')} board`, project: 'PAY' }] } }),
    'PUT /v1/tickets/board': () => result(true, 'Using Payments board'),
    'POST /v1/tickets/ENG-1/agents': () => result(true, 'Started a worker on ENG-1', 'info'),
    ...answer,
  }
  const w: World = {
    api: {
      ensure: async () => true,
      call: async (method, path, body) => {
        const url = new URL(path, 'http://dominusd')
        const b = (body ?? {}) as Record<string, unknown>
        api.push({ method, path: url.pathname, query: url.searchParams.toString(), body: b })
        const route = routes[`${method} ${url.pathname}`]
        return route ? route(b, url.searchParams) : { status: 404, body: { title: `no route ${method} ${url.pathname}` } }
      },
    },
    agents: () => [],
    go: async a => (calls.push(['go', a.id]), { ok: true, message: '' }),
    spawn: (cmd, args) => {
      calls.push(['spawn', cmd, args])
      const child = new EventEmitter() as ChildProcess
      Object.assign(child, { unref: () => {} })
      return child
    },
    envFile: '/nonexistent/dominus/.env',
  }
  const views: string[] = []
  const io = {
    ...w,
    draw: () => {},
    quit: () => void views.push('quit'),
    outside: (cmd: string, args: string[]) => (calls.push(['outside', cmd, ...args]), { status: 0 }) as never,
  }
  return { io, api, calls, views }
}

const fresh = (): TicketsState => start({ ...SETUP, check: { state: 'running' } }, prefsAt('/work'))
const asked = (api: { method: string; path: string; query: string }[]) => api.map(c => `${c.method} ${c.path}${c.query ? `?${c.query}` : ''}`)

test('it opens with dominusd’s board, links and setup, then asks it to fetch again: all of it on r, only the tickets on the timer', async () => {
  const s = fresh()
  const { io, api } = fake()
  const fx = ticketsEffects(s, io, { client: 'c', layout: 'layout-1' })
  await fx.load()
  assert.equal(s.screen, 'board')
  assert.deepEqual(
    [s.board?.unassigned.map(x => x.key), s.board?.mine.length],
    [BOARD.unassigned.map(x => x.key), BOARD.mine.length],
  )
  assert.equal('lane' in (s.board?.unassigned[0] ?? {}), false, 'a ticket is drawn as Jira gave it')
  assert.deepEqual(s.links, LINKS)
  assert.equal(s.prefs.showDone, true)
  assert.deepEqual(s.setup.check, { state: 'ok', name: 'Me' })
  await fx.run({ do: 'refresh' })
  await fx.refresh(false)
  assert.deepEqual(asked(api), ['GET /v1/tickets', 'POST /v1/tickets/refresh?wait=true', 'GET /v1/tickets', 'POST /v1/tickets/refresh?wait=true&fresh=false', 'GET /v1/tickets'])
  assert.equal(s.fetch.state, 'idle')
})

test('a dominusd that won’t answer is said in the footer, and the board isn’t left loading', async () => {
  const s = fresh()
  const { io } = fake()
  io.api = { ...io.api, ensure: async () => false }
  const fx = ticketsEffects(s, io, { client: 'c', layout: '' })
  await fx.load()
  assert.deepEqual(s.note, { text: "dominusd isn't answering", tone: 'bad' })
  assert.equal(s.board, null)
  s.board = structuredClone(BOARD)
  await fx.refresh(true)
  assert.equal(s.fetch.state, 'idle')
  assert.deepEqual(s.note, { text: "dominusd isn't answering", tone: 'bad' })
})

test('the picker fills from dominusd’s search, says why one failed, drops an answer to an older search; ↵ picks', async () => {
  const s = fresh()
  const { io, api } = fake()
  const fx = ticketsEffects(s, io, { client: 'c', layout: '' })
  s.picker = { query: 'pay', searched: 'pay', state: 'loading', boards: [], sel: 0 }
  await fx.run({ do: 'search', query: 'pay' })
  assert.deepEqual([s.picker.state, s.picker.boards], ['ok', [{ id: '7', name: 'pay board', project: 'PAY' }]])
  s.picker.searched = 'pays'
  await fx.run({ do: 'search', query: 'pay' })
  assert.equal(s.picker.boards.length, 1, 'an older search’s answer is dropped')
  const failing = fake({ 'GET /v1/tickets/boards': () => ({ status: 409, body: { type: 'jira-failed', title: 'Jira refused the token' } }) })
  s.picker = { query: 'x', searched: 'x', state: 'loading', boards: [], sel: 0 }
  await ticketsEffects(s, failing.io, { client: 'c', layout: '' }).run({ do: 'search', query: 'x' })
  assert.deepEqual([s.picker.state, s.picker.err], ['failed', 'Jira refused the token'])
  await fx.run({ do: 'pick', board: { id: '7', name: 'Payments', project: 'PAY' }, query: 'pay' })
  const put = api.find(c => c.method === 'PUT')
  assert.deepEqual([put?.query, put?.body], ['wait=true', { boardId: '7', name: 'Payments', project: 'PAY' }])
  assert.equal(s.picker, null)
  assert.deepEqual(s.note, { text: 'Using Payments board', tone: 'ok' })
  assert.equal(asked(api).at(-1), 'GET /v1/tickets')
  assert.equal(s.screen, 'board')
})

test('starting an agent asks dominusd once, however often it’s pressed; the popup is busy until it answers, then shows the link', async () => {
  const s = fresh()
  let answer = (_: ApiReply) => {}
  const { io, api } = fake({ 'POST /v1/tickets/ENG-1/agents': () => new Promise<ApiReply>(r => (answer = r)) })
  const fx = ticketsEffects(s, io, { client: 'c', layout: '' })
  await fx.load()
  const ticket = BOARD.unassigned[0]
  const first = fx.run({ do: 'start', ticket, role: 'work', fix: false })
  await fx.run({ do: 'start', ticket, role: 'work', fix: false })
  assert.match(s.note?.text ?? '', /ENG-1/)
  assert.equal(s.note?.tone, 'working')
  assert.equal(fx.busy(), true)
  await new Promise(r => setImmediate(r))
  assert.equal(api.filter(c => c.method === 'POST').length, 1)
  assert.deepEqual(api.find(c => c.method === 'POST')?.body, { role: 'work', isFix: false })
  answer(result(true, 'Started a worker on ENG-1', 'info'))
  await first
  await fx.settled()
  assert.equal(fx.busy(), false)
  assert.deepEqual(s.note, { text: 'Started a worker on ENG-1', tone: 'working' })
  assert.equal(asked(api).at(-1), 'GET /v1/tickets')
})

test('a role that already has an agent, or a start dominusd refused, says why', async () => {
  const s = fresh()
  const { io } = fake({ 'POST /v1/tickets/ENG-1/agents': () => ({ status: 409, body: { type: 'has-agent', title: 'ENG-1 already has a worker' } }) })
  const fx = ticketsEffects(s, io, { client: 'c', layout: '' })
  await fx.load()
  await fx.run({ do: 'start', ticket: BOARD.unassigned[0], role: 'work', fix: false })
  assert.deepEqual(s.note, { text: 'ENG-1 already has a worker', tone: 'bad' })
})

test('↵ on an agent goes to it in this window and closes; one the hub can’t open says so and stays', async () => {
  const s = fresh()
  const { io, calls, views } = fake()
  const agent = { id: 's1' } as Agent
  await ticketsEffects(s, io, { client: 'c', layout: 'layout-1' }).run({ do: 'go', agent, key: 'ENG-3' })
  assert.deepEqual([calls.at(-1), views], [['go', 's1'], ['quit']])
  const stuck = fake()
  stuck.io.go = async () => ({ ok: false, message: 'The hub isn’t running' })
  await ticketsEffects(s, stuck.io, { client: 'c', layout: '' }).run({ do: 'go', agent, key: 'ENG-3' })
  assert.deepEqual([s.note, stuck.views], [{ text: 'The hub isn’t running', tone: 'bad' }, []])
})

test('o opens the ticket; S opens Settings once the popup has closed; e edits .env, then dominusd checks it', async () => {
  const s = fresh()
  const { io, calls, views, api } = fake()
  const fx = ticketsEffects(s, io, { client: 'client-1', layout: '' })
  await fx.run({ do: 'open', url: 'https://acme.atlassian.net/browse/ENG-1', key: 'ENG-1' })
  assert.deepEqual(calls.at(-1), ['spawn', 'xdg-open', ['https://acme.atlassian.net/browse/ENG-1']])
  await fx.run({ do: 'settings' })
  const settings = calls.at(-1) as [string, string, string[]]
  assert.equal(settings[1], 'sh')
  assert.match(settings[2][2], /ghostty-settings$/)
  assert.equal(settings[2][3], 'client-1')
  assert.deepEqual(views, ['quit'])
  await fx.run({ do: 'env' })
  assert.equal(calls.some(c => c[0] === 'outside'), true)
  assert.deepEqual(asked(api), ['POST /v1/tickets/refresh?wait=true', 'GET /v1/tickets'])
})
