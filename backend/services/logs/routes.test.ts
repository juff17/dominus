import { type AskedOf, askRoute } from '../../../tests/ask-route.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { LogLine } from '../../core/logline.ts'
import { type Place, placeText } from '../../core/log-place.ts'
import { logger } from '../../core/log.ts'
import type { Context } from '../../server/context.ts'
import { Problem, type Reply } from '../../server/http.ts'
import { chatService } from './chat.ts'
import type { LogHub } from './hub.ts'
import { reportBook } from './reports.ts'
import { logRoutes } from './routes.ts'
import type { SearchAsk } from './search.ts'
import { watcherRoutes } from './watcher-routes.ts'
import { watcherService } from './watchers.ts'
import { PROD, STORE, STORE_API, STORE_WORKER } from '../../../tests/fixtures/names.ts'

const dirs: string[] = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))

const line = (ref: string): LogLine => ({ ref, at: 1000, place: `${STORE_API}/api-1/api`, pod: 'api-1', short: 'api-1', container: 'api', level: 'info', text: 'x', kind: 'line', head: null })
const agent = (o: Partial<Agent>): Agent => ({ id: 's1', jobId: 'job-1', state: 'idle', stopped: false, ...o }) as Agent
const WATCHER = agent({ id: 's-watch', jobId: 'job-watch' })
const CHATTER = agent({ id: 's-chat', jobId: 'job-chat' })

const wire = (reply: Reply) => ({ status: reply.status, json: JSON.parse(JSON.stringify('json' in reply ? reply.json : null)) })

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'log-routes-'))
  dirs.push(dir)
  const log = logger('logs')
  const searched: [string, SearchAsk][] = []
  const listed: string[] = []
  const hub = {
    find: (ref: string) => (/^L\d+$/.test(ref) ? line(ref) : undefined),
    open: () => ({ stream: { lines: [], status: null, problem: null }, close: () => {} }),
    details: async (p: Place) => ({ status: { place: placeText(p.path) }, groups: [], events: [], eventsProblem: null }),
    choices: async (p: Place | null) => (listed.push(p ? placeText(p.path) : ''), { path: p ? placeText(p.path) : '', level: '', problem: null, note: '', choices: [] }),
    search: async (p: Place, ask: SearchAsk) => (searched.push([placeText(p.path), ask]), { place: placeText(p.path), total: 0, groups: [], lines: [], reach: null, searched: { n: 1, of: 1 }, isCut: false, isOut: false, why: null }),
    reach: async () => 5,
    streamOf: () => undefined,
    codeOf: () => null,
  } as unknown as LogHub
  const agents = () => [WATCHER, CHATTER]
  const chats = chatService({ hub, agents, start: async () => ({ isOk: true, message: '', jobId: 'job-chat' }), restart: async () => ({ isOk: true, message: '' }), turnsOf: async () => [], now: Date.now, log, dir })
  const reports = reportBook({ now: Date.now, log, dir, note: () => 'n1', editNote: () => true, dropNote: () => {} })
  const started = async () => ({ isOk: true, message: '', jobId: 'job-watch' })
  const watchers = watcherService({
    hub, reports, agents, log, dir,
    start: started,
    resume: started,
    close: started,
    note: () => 'n1',
    dropNote: () => {},
    dropHold: () => {},
    isAntigravity: () => false,
    isHeld: () => false,
    isTrusted: () => true,
    command: id => `wait ${id}`,
    folder: () => '/code',
    limit: () => 10,
    timing: () => ({ gather: 0, hush: 1000, flood: 5 }),
    isNewLogin: false,
    isCut: () => false,
    resumesAfterRestart: () => true,
    claim: () => {},
    now: Date.now,
    random: () => 'abcde',
  })
  const ctx = { log, publish: () => {}, act: async (_asked: unknown, _name: string, _fields: unknown, work: () => Promise<unknown>): Promise<Reply> => ({ status: 200, json: await work() }) } as unknown as Context
  const logs = { hub, chats, watchers, reports }
  const routes = [...logRoutes(ctx, logs).routes, ...watcherRoutes(ctx, logs).routes]
  const ask = async (name: string, asked: AskedOf = {}) => wire(await askRoute(routes, name, asked))
  const refused = async (name: string, asked: AskedOf = {}): Promise<[number, string[]]> => {
    try {
      await ask(name, asked)
    } catch (err) {
      assert.ok(err instanceof Problem, String(err))
      return [err.status, err.errors.map(e => e.field)]
    }
    return assert.fail(`${name} took ${JSON.stringify(asked)}`)
  }
  await ask('POST /v1/watchers', { body: { prompt: 'Tell me if payments break', place: STORE_API } })
  await ask('POST /v1/logs/chats', { body: { chatId: PROD } })
  return { ask, refused, searched, listed, chats }
}

test('a search reads every place it names, and takes an empty value as one left out', async () => {
  const { ask, searched } = await setup()
  const r = await ask('GET /v1/logs/search', { query: `place=${STORE_API}&place=&place=${STORE_WORKER}&level=&from=&around=&selection=` })
  assert.deepEqual(r.json.places, [STORE_API, STORE_WORKER])
  assert.deepEqual(searched.map(([p, a]) => [p, a.levels, a.from, a.limit, a.previous]), [[STORE_API, null, null, 50, false], [STORE_WORKER, null, null, 50, false]])
  await ask('GET /v1/logs/search', { query: `place=${STORE_API}&level=warn&levels=debug&limit=5000` })
  assert.deepEqual(searched.at(-1)?.[1].levels, ['error', 'warn'])
  await ask('GET /v1/logs/search', { query: `place=${STORE_API}&levels=` })
  assert.deepEqual(searched.at(-1)?.[1].levels, [])
})

test('a search is refused on the field that is wrong', async () => {
  const { refused } = await setup()
  await Promise.all(
    [['', 'place'], ['place=', 'place'], ['level=loud', 'level'], ['levels=loud', 'levels'], ['limit=0', 'limit'], ['limit=5001', 'limit'], ['limit=', 'limit'], ['from=yesterday', 'from'], ['previous=1', 'previous'], [`q=${'x'.repeat(501)}`, 'q'], ['q=/(/', 'q']].map(async ([query, field]) => assert.deepEqual(await refused('GET /v1/logs/search', { query: field === 'place' ? query : `place=${STORE_API}&${query}` }), [422, [field]], query)),
  )
  assert.deepEqual(await refused('GET /v1/logs/search', { caller: agent({ id: 's-other', jobId: 'job-other' }) }), [422, ['place']])
})

test('a status lists what a place holds, and never what is inside a service', async () => {
  const { ask, refused, listed } = await setup()
  const at = async (query: string, caller?: Agent) => (await ask('GET /v1/logs/status', { query, caller })).json
  await Promise.all(
    ['', 'place=', `place=${PROD}`, `place=${STORE}`, 'place=local'].map(async query => assert.equal((await at(query)).details, null, query)),
  )
  assert.deepEqual(listed.splice(0), ['', '', PROD, STORE, 'local'])
  const service = await at(`place=${STORE_API}&reach=true`)
  assert.deepEqual([service.inside, service.details.status.place, service.reach], [null, STORE_API, 5])
  assert.deepEqual((await at('', WATCHER)).details.status.place, STORE_API, 'a watcher that names no place gets what it reads')
  assert.equal((await at('place=', WATCHER)).inside.path, '')
  listed.length = 0
  assert.equal((await at(`place=${STORE_API}&inside=true`)).inside, null, 'an agent may ask for a status, and only the app for the places')
  assert.equal(listed.length, 0)
  assert.deepEqual(await refused('GET /v1/logs/status', { query: 'place=--all' }), [422, ['place']])
})

test('the places inside any level are listed, the first level without a path', async () => {
  const { ask, refused, listed } = await setup()
  const inside = async (query: string) => (await ask('GET /v1/logs/places', { query })).json.path
  await Promise.all(['', 'path='].map(async query => assert.equal(await inside(query), '')))
  await Promise.all([STORE_API, `${STORE_API}/api-1`, 'local/petstore', 'local/petstore/api'].map(async path => assert.equal(await inside(`path=${path}`), path)))
  assert.equal(listed.length, 6)
  assert.deepEqual(await refused('GET /v1/logs/places', { query: 'path=--all' }), [422, ['path']])
})

test('what is on screen: nulls and blanks stand for their defaults, and a range needs its start', async () => {
  const { ask, refused, chats } = await setup()
  const view = (panes: unknown) => ({ params: { chatId: PROD }, body: { panes } })
  const name = 'PUT /v1/logs/chats/{chatId}/view'
  assert.equal((await ask(name, view([{ place: STORE_API, query: null, levels: null, time: null, more: 1 }, { place: STORE_WORKER, levels: ['error'], time: { mode: 'range', from: 5, to: null } }]))).status, 204)
  assert.deepEqual(chats.placesOnScreen(PROD), [STORE_API, STORE_WORKER])
  await Promise.all(
    ([
      [undefined, 'panes'],
      [[1, 2, 3].map(() => ({ place: STORE_API })), 'panes'],
      [[null], 'panes[0]'],
      [[{ place: ' ' }], 'panes[0].place'],
      [[{ place: '--all' }], 'panes[0].place'],
      [[{ place: STORE_API, query: '/(/' }], 'panes[0].query'],
      [[{ place: STORE_API, time: { mode: 'range' } }], 'panes[0].time.from'],
      [[{ place: STORE_API, time: { mode: 'live', to: 1.5 } }], 'panes[0].time.to'],
      [[{ place: STORE_API, time: {} }], 'panes[0].time.mode'],
    ] as const).map(async ([panes, field]) => assert.deepEqual(await refused(name, view(panes)), [422, [field]], JSON.stringify(panes))),
  )
})

test('a selection counts a line named twice once, and holds 2,000', async () => {
  const { ask, refused } = await setup()
  const refs = Array.from({ length: 2000 }, (_, i) => `L${i}`)
  assert.equal((await ask('POST /v1/logs/selections', { body: { refs: [...refs, ...refs] } })).json.refs.length, 2000)
  await Promise.all(
    [{}, { refs: null }, { refs: [] }, { refs: [...refs, 'L2000'] }].map(async body => assert.deepEqual(await refused('POST /v1/logs/selections', { body }), [422, ['refs']])),
  )
  assert.equal((await refused('POST /v1/logs/selections', { body: { refs: ['gone'] } }))[0], 409)
})

test('a comment is trimmed after its length is checked; its agent only answers it, and you reply or resolve', async () => {
  const { ask, refused } = await setup()
  const selection = (await ask('POST /v1/logs/selections', { body: { refs: ['L1'] } })).json.id
  const add = (text: unknown) => ({ body: { chatId: PROD, selection, text } })
  const made = (await ask('POST /v1/logs/comments', add(' Why? '))).json.comment
  assert.equal(made.thread[0].text, 'Why?')
  await Promise.all(
    [undefined, null, ' ', ` ${'x'.repeat(4000)}`].map(async text => assert.deepEqual(await refused('POST /v1/logs/comments', add(text)), [422, ['text']])),
  )
  const name = 'PATCH /v1/logs/comments/{commentId}'
  const params = { commentId: made.id }
  await Promise.all(
    ([[{ answer: 'x', state: 'resolved' }, 'state'], [{ answer: 'x', more: 1 }, 'more'], [{}, 'answer'], [{ answer: ' ' }, 'answer'], [{ answer: 'x'.repeat(601) }, 'answer']] as const).map(async ([body, field]) => assert.deepEqual(await refused(name, { params, body, caller: CHATTER }), [422, [field]], JSON.stringify(body).slice(0, 60))),
  )
  assert.equal((await refused(name, { params, body: { answer: 'x' }, caller: WATCHER }))[0], 404)
  assert.equal((await ask(name, { params, body: { answer: ' Because. ' }, caller: CHATTER })).json.comment.thread.at(-1).text, 'Because.')
  assert.match((await ask(name, { params, body: { reply: ' And now? ', more: 1 } })).json.typed, /And now\?$/)
  await Promise.all(
    [{}, { reply: ' ' }, { state: '' }].map(async body => assert.deepEqual(await refused(name, { params, body }), [422, ['state']])),
  )
  assert.equal((await ask(name, { params, body: { reply: null, state: 'resolved' } })).json.comment.state, 'resolved')
})

test('the context block takes a time in milliseconds, and refuses anything else', async () => {
  const { ask, refused } = await setup()
  const name = 'GET /v1/logs/context'
  assert.match((await ask(name, { query: `chatId=${PROD}&since=${Date.now()}&refs=k9` })).json.block, /k9/)
  assert.equal((await ask(name, { query: 'whole=true&refs=', caller: CHATTER })).status, 200)
  await Promise.all(
    ['x', '', '-1', '1.5'].map(async since => assert.deepEqual(await refused(name, { query: `chatId=${PROD}&since=${since}` }), [422, ['since']], since)),
  )
  assert.deepEqual(await refused(name), [422, ['chatId']])
  assert.equal((await refused(name, { caller: WATCHER }))[0], 403)
})

test('a watcher: null leaves a field out, a blank name is refused, and other blanks clear', async () => {
  const { ask, refused } = await setup()
  const name = 'PATCH /v1/watchers/{watcherId}'
  const mine = (body: unknown) => ({ params: { watcherId: 'me' }, body, caller: WATCHER })
  const x = (await ask(name, mine({ name: ' Payments ', reads: null, wakeOn: [{ on: 'lines', level: 'warn', query: null }, { on: 'digest' }], quietAbout: 'restarts', more: 1 }))).json
  assert.deepEqual([x.name, x.reads, x.wakeSays, x.quietAbout], ['Payments', [STORE_API], ['warn lines and worse', 'a digest every 15 minutes'], 'restarts'])
  assert.equal((await ask(name, mine({ quietAbout: ' ' }))).json.quietAbout, '')
  await Promise.all(
    ([
      [{}, 'name'],
      [{ name: null }, 'name'],
      [{ name: ' ' }, 'name'],
      [{ name: ` ${'x'.repeat(40)}` }, 'name'],
      [{ reads: [] }, 'reads'],
      [{ reads: Array(13).fill(STORE_API) }, 'reads'],
      [{ wakeOn: [] }, 'wakeOn'],
      [{ wakeOn: [{ on: 'lines' }] }, 'wakeOn[0]'],
      [{ wakeOn: [{ on: 'digest', everyMins: 4 }] }, 'wakeOn[0].everyMins'],
      [{ wakeOn: [{ on: 'daily', at: '25:00' }] }, 'wakeOn[0].at'],
    ] as const).map(async ([body, field]) => assert.deepEqual(await refused(name, mine(body)), [422, [field]], JSON.stringify(body))),
  )
  assert.equal((await refused(name, { ...mine({ name: 'x' }), params: { watcherId: 'wnone' } }))[0], 404)
})

test('a watcher starts with an end still to come, or none', async () => {
  const { refused, ask } = await setup()
  const name = 'POST /v1/watchers'
  await Promise.all(
    ([[{ prompt: ' ' }, 'prompt'], [{ prompt: `\r${'x'.repeat(4000)}` }, 'prompt'], [{ prompt: 'x', until: 5 }, 'until'], [{ prompt: 'x', until: 'later' }, 'until'], [{ prompt: 'x', place: '--all' }, 'place']] as const).map(async ([body, field]) => assert.deepEqual(await refused(name, { body }), [422, [field]])),
  )
  assert.equal((await refused(name, { body: { prompt: 'x', selection: 'k9' } }))[0], 409)
  assert.equal((await ask(name, { body: { prompt: 'x', place: '', selection: '', until: null } })).json.isOk, true)
})

test('reports: a cited line counts once, blanks and nulls keep what was there, and every service asked for is matched', async () => {
  const { ask, refused } = await setup()
  const say = { kind: 'worth_knowing', title: ' Slow ', why: 'The db.' }
  const report = (more: object = {}) => ({ caller: WATCHER, body: { ...say, ...more } })
  const twice = Array(11).fill('L1')
  const made = (await ask('POST /v1/reports', report({ lines: twice, next: null, services: null, sameAs: '' }))).json
  assert.deepEqual([made.title, made.next, made.services, made.lines.length, made.sameAs, 'note' in made], ['Slow', '', [STORE_API], 1, null, false])
  await Promise.all(
    ([[{ kind: 'urgent' }, 'kind'], [{ title: ' ' }, 'title'], [{ why: null }, 'why'], [{ next: 'x'.repeat(161) }, 'next'], [{ lines: Array.from({ length: 11 }, (_, i) => `L${i}`) }, 'lines'], [{ lines: ['nope'] }, 'lines'], [{ services: Array(11).fill('a') }, 'services'], [{ sameAs: 'r99' }, 'sameAs']] as const).map(async ([more, field]) => assert.deepEqual(await refused('POST /v1/reports', report(more)), [422, [field]], JSON.stringify(more).slice(0, 60))),
  )
  const update = (body: object) => ({ params: { reportId: made.id }, caller: WATCHER, body })
  const name = 'POST /v1/reports/{reportId}/updates'
  const now = (await ask(name, update({ news: ' Worse ', why: ' ', kind: null, lines: twice }))).json
  assert.deepEqual([now.why, now.kind, now.lines.length, now.updates[0].text], ['The db.', 'worth_knowing', 1, 'Worse'])
  await Promise.all(
    ([[{}, 'news'], [{ news: 'x', title: ' ' }, 'title'], [{ news: 'x', kind: 'all_fine' }, 'kind']] as const).map(async ([body, field]) => assert.deepEqual(await refused(name, update(body)), [422, [field]])),
  )
  const about = async (query: string) => (await ask('GET /v1/reports', { query })).json.reports.length
  assert.deepEqual([await about(''), await about('service='), await about('service=billing'), await about('service=billing&service=PETSTORE-API')], [1, 1, 0, 1])
  const mark = (body: object) => ({ params: { reportId: made.id }, body })
  await Promise.all(
    [{}, { isSeen: false }, { state: 'open' }].map(async body => assert.deepEqual(await refused('PATCH /v1/reports/{reportId}', mark(body)), [422, ['state']])),
  )
  assert.equal((await ask('PATCH /v1/reports/{reportId}', mark({ isSeen: true }))).json.isSeen, true)
  assert.equal((await ask('PATCH /v1/reports/{reportId}', mark({ state: 'done' }))).json.state, 'done')
})
