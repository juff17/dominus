import { type AskedOf, askRoute } from '../../../tests/ask-route.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import type { Agent } from '../../agents/classify.ts'
import type { Past } from '../../agents/history.ts'
import { logger } from '../../core/log.ts'
import type { Settings } from '../../settings/catalog.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import type { PrMonitor } from '../monitors/public.ts'
import type { Context } from '../../server/context.ts'
import type { Events } from '../../server/module.ts'
import { Problem, type Reply } from '../../server/http.ts'
import { startModel } from './board.ts'
import { draftRoutes } from './draft-routes.ts'
import { type DraftWorld, draftsService } from './draft-service.ts'
import { draftStore } from './drafts.ts'
import { SETTINGS, fakeWorld, prefsAt, setup } from './fixtures.test.ts'
import type { TicketNeeds } from './open.ts'
import { ticketRoutes } from './routes.ts'
import { ticketsService } from './service.ts'
import { ok } from '../../core/result.ts'
import type { TicketFields } from '../../clients/jira/tracker.ts'
import { ACCOUNT_EMAIL, PROJECT, pullUrl } from '../../../tests/fixtures/names.ts'

const dirs: string[] = []
after(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })))
process.env.AGENT_HUB_SETTINGS = join(mkdtempSync(join(tmpdir(), 'ticket-settings-')), 'settings.json')
for (const key of ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'JIRA_TOKEN_KIND']) delete process.env[key]

const SESSION = { id: 's1', jobId: 'job-1', title: 'x', kind: 'bg', cwd: '/', state: 'idle', stopped: false } as Agent
const FIELDS: TicketFields = { project: 'ENG', types: [{ id: '1', name: 'Story', fields: [{ id: 'extra', name: 'Extra', required: false, multi: false, isExtra: true, options: [] }] }], sprints: [], teams: [], defaults: {} }

const wire = (reply: Reply) => ({ status: reply.status, json: JSON.parse(JSON.stringify('json' in reply ? reply.json : null)) })

async function open({ pasts = [] as Past[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ticket-routes-'))
  dirs.push(dir)
  const { w } = fakeWorld(dir)
  writeFileSync(w.envFile, '')
  const picked: unknown[] = []
  const searched: string[] = []
  const tracker = w.tracker({ site: '', email: '', token: '', kind: 'scoped', board: '', cloudId: '', teamId: '' } as unknown as Parameters<typeof w.tracker>[0])
  const m = startModel(setup, prefsAt('/work'))
  const seen = { agents: [] as Agent[], hosts: [] as HostResult[], monitors: [] as PrMonitor[], transcripts: {} as Record<string, string>, pasts: '', opened: [] as ReturnType<TicketNeeds['openedBy']>, isListed: true }
  const real = ticketsService(m, { ...w, agents: () => seen.agents, transcript: a => seen.transcripts[a.id] ?? null, tracker: () => ({ ...tracker, boards: async q => (searched.push(q), { ok: true, value: [] }) }) })
  const started: unknown[][] = []
  const svc: typeof real = { ...real, pick: async b => (picked.push(b), ok('')), start: async (t, ...o) => (started.push([t.key, ...o]), ok('')) }
  await svc.refresh()
  const log = logger('tickets')
  const ctx = { log, publish: () => {}, state: () => ({ at: 1, agents: seen.agents, isListed: seen.isListed }), agents: () => seen.agents, act: async (_asked: unknown, _name: string, _fields: unknown, work: () => Promise<unknown>): Promise<Reply> => ({ status: 200, json: await work() }) } as unknown as Context
  const drafting: DraftWorld = {
    store: draftStore(join(dir, 'drafts')),
    now: Date.now,
    agents: () => [],
    start: async () => ({ err: '', name: 'writer', jobId: 'job-w' }),
    stop: async () => ({ ok: true, err: '' }),
    tell: async () => ({ how: 'sent', err: '' }),
    hasSession: () => false,
    writer: () => ({ id: 'jira', fields: async () => ({ ok: true, value: FIELDS }), file: async () => ({ ok: false, why: 'failed', err: 'no' }) }),
    board: () => ({ id: '42', name: 'Payments', sprint: null }),
    provider: 'jira',
    settings: () => ({ ...SETTINGS, 'tickets.write.skill': 'dominus:ticket-write', 'tickets.write.model': 'sonnet', 'tickets.write.effort': 'medium' }) as Settings,
    folder: () => dir,
    installed: () => true,
  }
  const drafts = draftsService(drafting)
  const needs: Omit<TicketNeeds, 'closeWriter'> = {
    hosts: () => seen.hosts,
    monitorsNow: () => () => seen.monitors,
    past: { record: () => {}, list: () => pasts, readAhead: async () => {}, among: () => [], find: () => undefined, hide: () => false, isReadOnly: () => false, version: () => seen.pasts },
    openedBy: () => seen.opened,
    reopenRefused: () => null,
    reopen: async () => ({ ...ok(''), data: { jobId: 'job-2' } }),
  }
  const k = { m, svc, envFile: w.envFile, isOpened: true, reviewedBy: () => [], ofAgents: () => ({}), url: svc.url }
  const parts = [ticketRoutes(ctx, k, needs), draftRoutes(ctx, drafts)]
  const ask = async (name: string, asked: AskedOf = {}) => wire(await askRoute(parts.flatMap(p => p.routes), name, asked))
  const refused = async (name: string, asked: AskedOf = {}): Promise<[number, string, string[]]> => {
    try {
      await ask(name, asked)
    } catch (err) {
      assert.ok(err instanceof Problem, String(err))
      return [err.status, err.type, err.errors.map(e => e.field)]
    }
    return assert.fail(`${name} took ${JSON.stringify(asked).slice(0, 200)}`)
  }
  const versionOf = (topic: string) => parts.flatMap(p => p.resources ?? []).find(r => r.topic === topic)?.version()
  const hear = <E extends keyof Events>(event: E, what: Events[E]) => {
    for (const on of parts.flatMap(p => p.on ?? [])) on[event]?.(what)
  }
  const envText = () => readFileSync(w.envFile, 'utf8')
  return { svc, ask, refused, versionOf, hear, started, envText, envFile: w.envFile, picked, searched, drafts, m, seen }
}

test('the Jira login: null clears a value, an unknown one is refused, and nothing to change is refused', async () => {
  const { ask, refused, envText } = await open()
  const name = 'PUT /v1/jira'
  const saved = (await ask(name, { body: { email: ACCOUNT_EMAIL, kind: 'classic' } })).json
  assert.deepEqual([saved.email, saved.kind, saved.name], [ACCOUNT_EMAIL, 'classic', null])
  assert.equal((await ask(name, { body: { email: null } })).json.email, '')
  assert.doesNotMatch(envText(), new RegExp(ACCOUNT_EMAIL))
  await Promise.all(
    ([[{}, 'body'], [{ email: 1 }, 'email'], [{ kind: 'other' }, 'kind'], [{ kind: '' }, 'kind'], [{ email: 'x', password: 'y' }, 'password'], [{ email: 'a\nb' }, 'body']] as const).map(async ([body, field]) => assert.deepEqual(await refused(name, { body }), [422, 'invalid', [field]], JSON.stringify(body))),
  )
})

test('the Jira token moves to the keyring by store alone', async () => {
  const { refused, envFile, envText } = await open()
  const name = 'PUT /v1/jira'
  assert.deepEqual(await refused(name, { body: { store: 'keyring', email: 'x' } }), [422, 'invalid', ['store']])
  assert.deepEqual(await refused(name, { body: { store: 'keyring', token: null } }), [422, 'invalid', ['store']])
  assert.deepEqual(await refused(name, { body: { store: 'file' } }), [422, 'invalid', ['store']])
  assert.deepEqual(await refused(name, { body: { store: 'keyring' } }), [409, 'no-token', []])
  writeFileSync(envFile, 'JIRA_API_TOKEN=not-real\n')
  assert.deepEqual(await refused(name, { body: { store: 'keyring' } }), [409, 'no-keyring', []])
  assert.match(envText(), /JIRA_API_TOKEN=not-real/)
})

test('everything the ticket board shows makes it out of date when it changes, and a new fetch the details too', async () => {
  const { m, seen, versionOf } = await open()
  const [ticket] = [...(m.board?.unassigned ?? []), ...(m.board?.mine ?? [])]
  assert.ok(ticket)
  seen.agents = [SESSION]
  const url = pullUrl(77)
  const mark = { forge: 'gh', host: 'github.com', repo: PROJECT, number: 77, url, title: 'Retry the sync job', ref: '#77', at: 1, state: 'open' } as const
  const changes: Record<string, () => void> = {
    'the time of the fetch': () => void (m.fetchedAt += 1),
    'how the fetch goes': () => void (m.fetch = { ...m.fetch, at: m.fetch.at + 1 }),
    'the setup': () => void (m.setup = { ...m.setup, boardName: 'Other' }),
    'who you are': () => void (m.me = { id: 'me-2', name: 'Other' }),
    'a ticket’s column': () => void (ticket.column = `${ticket.column}-next`),
    'a move under way': () => void (m.moving = { [ticket.key]: { from: 'a', to: 'b' } }),
    'a start that failed': () => void (m.failed = { [ticket.key]: { at: 1, err: 'no', role: 'work' } as unknown as (typeof m.failed)[string] }),
    'the past agents': () => void (seen.pasts = '2'),
    'a ticket’s PR': () => void (m.links = { [ticket.key]: { work: { name: 'x', at: 1, prs: [mark] } } }),
    'what the forge says of that PR': () => void (seen.hosts = [{ forge: 'gh', host: 'github.com', me: '', at: 1, ms: 1, ok: true, prs: [{ url, title: 'Renamed', draft: true, pipeline: null, reviews: null, branch: { state: 'ok', behind: 0 } } as unknown as Pr] }]),
    'a monitor on that PR': () => void (seen.monitors = [{ key: 'k1', agentId: 's1' } as unknown as PrMonitor]),
    'a ticket an agent opened': () => void (seen.opened = [{ ticket: 'ENG-900', url: '', at: 1 }]),
  }
  const quiet = Object.entries(changes).filter(([, change]) => {
    const was = JSON.stringify(versionOf('tickets'))
    change()
    return JSON.stringify(versionOf('tickets')) === was
  })
  assert.deepEqual(quiet.map(([what]) => what), [])
  const was = versionOf('board')
  m.fetchedAt += 1
  assert.notEqual(versionOf('board'), was)
})

test('an agent makes the ticket board out of date exactly when it shows something else of it', async () => {
  const { ask, m, seen, versionOf } = await open()
  m.links = { 'ENG-1': { work: { name: 'x', at: 1, jobId: 'job-1' }, review: { name: 'by name', at: 1 } }, 'ENG-900': { work: { name: 'off the board', at: 1 } } }
  const read = async () => [JSON.stringify([await ask('GET /v1/tickets'), await ask('GET /v1/tickets/{ticketKey}/context', { params: { ticketKey: 'ENG-1' }, query: 'role=review' })]), JSON.stringify(versionOf('tickets'))]
  const all = (...agents: object[]) => () => void (seen.agents = agents as Agent[])
  const other = { ...SESSION, id: 's9', jobId: 'job-9', title: 'other' }
  const reviewer = { ...other, id: 's2', jobId: 'job-2', title: 'by name' }
  const steps: [string, () => void, boolean][] = [
    ['an agent on no ticket starts', all(other), false],
    ['it works and is renamed', all({ ...other, state: 'working', title: 'busy', cmd: 'ls' }), false],
    ['the worker starts', all(other, SESSION), true],
    ['the worker works', all(other, { ...SESSION, state: 'working', cmd: 'ls', stateSince: 5 }), false],
    ['the worker is renamed', all(other, { ...SESSION, title: 'named' }), false],
    ['the worker has a transcript', () => void (seen.transcripts = { s1: '/t/s1.jsonl' }), true],
    ['the reviewer starts', all(SESSION, reviewer), true],
    ['the reviewer needs you', all(SESSION, { ...reviewer, state: 'needs' }), false],
    ['the reviewer goes by another name', all(SESSION, { ...reviewer, title: 'not by name' }), true],
    ['the worker carries on in another session', all({ ...SESSION, id: 's5' }), true],
    ['the agent of a ticket off the board starts', all({ ...SESSION, id: 's5' }, { ...other, title: 'off the board' }), true],
    ['it opens in a tab', all({ ...SESSION, id: 's5', kind: 'tab' }, { ...other, title: 'off the board' }), true],
    ['they end', all(), true],
  ]
  let was = await read()
  for (const [what, change, wanted] of steps) {
    change()
    const now = await read()
    assert.deepEqual([now[0] !== was[0], now[1] !== was[1]], [wanted, wanted], `${what}: the answer and its version`)
    was = now
  }
})

test('boards: no words list them all, and one picked by its id alone goes by it', async () => {
  const { ask, refused, picked, searched } = await open()
  await ask('GET /v1/tickets/boards')
  await ask('GET /v1/tickets/boards', { query: 'q=Pay' })
  assert.deepEqual(searched, ['', 'Pay'])
  await ask('PUT /v1/tickets/board', { body: { boardId: '7', name: null } })
  assert.deepEqual(picked, [{ id: '7', name: '7', project: '' }])
  await Promise.all(
    ([[{}, 'boardId'], [{ boardId: ' ' }, 'boardId'], [{ boardId: '7', project: {} }, 'project']] as const).map(async ([body, field]) => assert.deepEqual(await refused('PUT /v1/tickets/board', { body }), [422, 'invalid', [field]])),
  )
  await Promise.all(
    ['', 'path='].map(async query => assert.deepEqual(await refused('GET /v1/tickets/icons', { query }), [422, 'invalid', ['path']])),
  )
})

test('an agent on a ticket: what is only for a reviewer is refused for a worker, and nulls are left out', async () => {
  const { ask, refused, started } = await open()
  const name = 'POST /v1/tickets/{ticketKey}/agents'
  const on = (body: unknown, ticketKey = 'ENG-1') => ({ params: { ticketKey }, body })
  await ask(name, on({ role: 'review', isFix: null, scope: 'test', context: null, environmentId: null, more: 1 }))
  assert.deepEqual(started, [['ENG-1', 'review', false, '', '', 'test']])
  await Promise.all(
    ([
      [{}, 'role'],
      [{ role: 'boss' }, 'role'],
      [{ role: 'work', isFix: true }, 'isFix'],
      [{ role: 'work', scope: 'both' }, 'scope'],
      [{ role: 'review', scope: 'none' }, 'scope'],
      [{ role: 'review', scope: 'review', environmentId: 'qa' }, 'environmentId'],
      [{ role: 'work', context: 'x'.repeat(2001) }, 'context'],
    ] as const).map(async ([body, field]) => assert.deepEqual(await refused(name, on(body)), [422, 'invalid', [field]], JSON.stringify(body).slice(0, 60))),
  )
  assert.equal((await refused(name, on({ role: 'work' }, 'ENG-99')))[0], 404)
  assert.deepEqual(await refused('POST /v1/tickets/{ticketKey}/agents/{role}/reopen', { params: { ticketKey: 'ENG-1', role: 'boss' } }), [422, 'invalid', ['role']])
  const shown = (await ask('GET /v1/tickets')).json.tickets[0]
  assert.deepEqual(shown.agents, { work: null, review: null })
})

test('a move and the quick adds name what is wrong with them', async () => {
  const { refused, ask } = await open()
  const params = { ticketKey: 'ENG-1' }
  await Promise.all(
    [undefined, ' ', '99'].map(async columnId => assert.deepEqual(await refused('POST /v1/tickets/{ticketKey}/move', { params, body: { columnId } }), [422, 'invalid', ['columnId']])),
  )
  await Promise.all(
    ['', 'role=', 'role=boss'].map(async query => assert.deepEqual(await refused('GET /v1/tickets/{ticketKey}/context', { params, query }), [422, 'invalid', ['role']])),
  )
  assert.deepEqual((await ask('GET /v1/tickets/{ticketKey}/context', { params, query: 'role=work' })).json, { max: 2000, chips: [] })
})

test('a draft: its fields are checked one by one, and an unknown one is refused', async () => {
  const { ask, refused, drafts, versionOf } = await open()
  const name = 'POST /v1/tickets/session-drafts'
  const write = (more: object) => ({ caller: SESSION, body: { title: '[api] Limit exports', body: '', ...more } })
  const { id, version } = (await ask(name, write({ fields: { type: '', priority: null, labels: ['a'], custom: { customfield_10050: '7' } }, repo: null, why: null }))).json
  assert.deepEqual([version, drafts.fieldsOf(String(id))], [1, { labels: ['a'], custom: { customfield_10050: '7' } }])
  await Promise.all(
    ([
      [{ title: ' ' }, 'title'],
      [{ body: null }, 'body'],
      [{ fields: [] }, 'fields'],
      [{ fields: { team: 'x' } }, 'fields.team'],
      [{ fields: { labels: 'x' } }, 'fields.labels'],
      [{ fields: { custom: { summary: 'x' } } }, 'fields.custom'],
      [{ fields: { custom: { customfield_1: 1 } } }, 'fields.custom.customfield_1'],
      [{ fields: { custom: { customfield_1: 'x'.repeat(5001) } } }, 'fields.custom.customfield_1'],
    ] as const).map(async ([more, field]) => assert.deepEqual(await refused(name, write(more)), [422, 'invalid', [field]], JSON.stringify(more).slice(0, 60))),
  )

  const params = { draftId: String(id) }
  const edit = (body: object) => refused('PUT /v1/tickets/drafts/{draftId}', { params, body })
  await Promise.all(
    [undefined, null, -1, 1.5, '1'].map(async v => assert.deepEqual(await edit({ version: v, title: 'x' }), [422, 'invalid', ['version']], String(v))),
  )
  assert.deepEqual(await edit({ version: 0, title: 'x' }), [409, 'stale', []])
  assert.deepEqual(await edit({ version: 1, title: '' }), [422, 'invalid', []])
  const note = (body: object) => refused('POST /v1/tickets/drafts/{draftId}/notes', { params, body })
  await Promise.all(
    [undefined, ' ', 'x'.repeat(4001)].map(async text => assert.deepEqual(await note({ text }), [422, 'invalid', ['text']])),
  )
  assert.deepEqual(await note({ text: 'x', quote: ['x'] }), [422, 'invalid', ['quote']])

  const was = versionOf('drafts') as Map<string, string>
  assert.equal(drafts.unseen(), 1)
  await Promise.all(
    [{}, { isSeen: false }].map(async body => assert.deepEqual(await refused('PUT /v1/tickets/drafts/{draftId}/marks', { params, body }), [422, 'invalid', ['isSeen']])),
  )
  assert.equal((await ask('PUT /v1/tickets/drafts/{draftId}/marks', { params, body: { isSeen: true } })).status, 204)
  assert.equal(drafts.unseen(), 0)
  assert.notEqual((versionOf('drafts') as Map<string, string>).get(String(id)), was.get(String(id)))
  assert.equal((await refused('PUT /v1/tickets/drafts/{draftId}/marks', { params: { draftId: 'nope' }, body: { isSeen: true } }))[0], 404)
  assert.equal((await refused('PUT /v1/tickets/drafts/{draftId}/marks', { params, body: { isSeen: true }, caller: SESSION }))[0], 403)
})

test('a new draft asks for words and only takes pictures pasted for a ticket, and the fields leave out the optional ones', async () => {
  const { ask, refused } = await open()
  await Promise.all(
    ([[{}, 'ask'], [{ ask: ' ' }, 'ask'], [{ ask: 'x', images: ['/etc/passwd'] }, 'images']] as const).map(async ([body, field]) => assert.deepEqual(await refused('POST /v1/tickets/drafts', { body }), [422, 'invalid', [field]])),
  )
  assert.equal((await ask('POST /v1/tickets/drafts', { body: { ask: 'x', images: null, repo: '', skill: '', sprint: null } })).status, 201)
  const fieldsAt = async (query: string) => (await ask('GET /v1/tickets/fields', { query })).json.types[0].fields
  assert.deepEqual([(await fieldsAt('')).length, (await fieldsAt('all=true')).length], [0, 1])
  assert.equal((await refused('GET /v1/tickets/fields', { query: 'draftId=' }))[0], 404)
  assert.deepEqual(await refused('GET /v1/tickets/fields', { query: 'fresh=1' }), [422, 'invalid', ['fresh']])
})

test('a ticket keeps its agent when the session is reopened from Past, and a rule’s old failure to start it is over', async () => {
  const { ask, hear, m, seen } = await open()
  const failed = { role: 'work', message: 'no repo', at: 1 } as const
  const prs = [{ forge: 'gh', host: 'github.com', repo: PROJECT, number: 77, url: pullUrl(77), title: 'Retry the sync job', ref: '#77', at: 1, state: 'open' }] as const
  m.links = { 'ENG-1': { work: { name: 'x', at: 1, jobId: 'job-1', prs: [...prs] }, review: { name: 'y', at: 1, jobId: 'job-r' } }, 'ENG-2': { work: { name: 'z', at: 1, jobId: 'job-z' } } }
  m.failed = { 'ENG-1': failed, 'ENG-2': failed }
  const others = [m.links['ENG-1']?.review, m.links['ENG-2']]
  hear('agent reopened', { id: 's1', from: 'job-1', jobId: 'job-2' })
  seen.agents = [{ ...SESSION, jobId: 'job-2' }]
  const shown = (await ask('GET /v1/tickets')).json.tickets.find((x: { key: string }) => x.key === 'ENG-1')
  assert.deepEqual([shown.agents.work, shown.ended.work, shown.startFailed, shown.pr.number ?? shown.pr.ref], ['s1', undefined, null, '#77'])
  assert.deepEqual([m.links['ENG-1']?.review, m.links['ENG-2']], others, 'no other link moves')
  assert.deepEqual(m.failed['ENG-2'], failed)
  hear('agent reopened', { id: 's9', from: 'job-9', jobId: 'job-10' })
  assert.equal(m.links['ENG-1']?.work?.jobId, 'job-2', 'a session of no ticket changes nothing')
})

test('reopening a ticket’s agent ends a rule’s old failure to start that role, and no other', async () => {
  const past = { id: 's1', jobId: 'job-1', title: 'x', startedAt: 1, endedAt: 2 } as Past
  const { ask, m } = await open({ pasts: [past] })
  m.links = { 'ENG-1': { work: { name: 'x', at: 1, jobId: 'job-1' } }, 'ENG-2': { work: { name: 'x', at: 1, jobId: 'job-1' } } }
  m.failed = { 'ENG-1': { role: 'work', message: 'no repo', at: 1 }, 'ENG-2': { role: 'review', message: 'no repo', at: 1 } }
  const reopen = (ticketKey: string) => ask('POST /v1/tickets/{ticketKey}/agents/{role}/reopen', { params: { ticketKey, role: 'work' } })
  assert.equal((await reopen('ENG-1')).json.isOk, true)
  assert.deepEqual([m.links['ENG-1']?.work?.jobId, m.failed['ENG-1']], ['job-2', undefined])
  assert.equal((await reopen('ENG-2')).json.isOk, true)
  assert.equal(m.failed['ENG-2']?.role, 'review')
})

test('no agent starts on a ticket before every agent is known', async () => {
  const { ask, refused, seen, started } = await open()
  const start = ['POST /v1/tickets/{ticketKey}/agents', { params: { ticketKey: 'ENG-1' }, body: { role: 'work' } }] as const
  seen.isListed = false
  assert.deepEqual(await refused(...start), [503, 'starting', []])
  assert.equal(started.length, 0)
  seen.isListed = true
  assert.equal((await ask(...start)).status, 200)
  assert.equal(started.length, 1)
})

test('a start by hand is refused while a rule is still starting that agent, so what was typed for it is kept', async () => {
  const { refused, ask, svc, started } = await open()
  let under = ''
  Object.assign(svc, { isStarting: (key: string, role: string) => under === `${key}:${role}` })
  const start = ['POST /v1/tickets/{ticketKey}/agents', { params: { ticketKey: 'ENG-1' }, body: { role: 'work', context: 'mind the retries' } }] as const
  under = 'ENG-1:work'
  assert.deepEqual(await refused(...start), [409, 'starting', []])
  assert.equal(started.length, 0)
  under = 'ENG-1:review'
  assert.equal((await ask(...start)).status, 200)
})

test('a field the user changed after the writer read its draft is not written over until it reads again', async () => {
  const { ask, refused, drafts } = await open()
  const { id } = (await ask('POST /v1/tickets/session-drafts', { caller: SESSION, body: { title: '[api] Limit exports', body: 'b', fields: { type: 'Story' } } })).json
  const params = { draftId: String(id) }
  const read = (caller?: Agent) => ask('GET /v1/tickets/drafts/{draftId}', { params, ...(caller ? { caller } : {}) })
  const save = { params, caller: SESSION, body: { version: 1, title: '[api] Limit exports', body: 'b2', fields: { type: 'Story' } } }
  await read(SESSION)
  await ask('PUT /v1/tickets/drafts/{draftId}', { params, body: { version: 1, fields: { type: 'Bug' } } })
  await read()
  assert.deepEqual(await refused('POST /v1/tickets/drafts/{draftId}/versions', save), [409, 'stale', []])
  assert.equal(drafts.fieldsOf(String(id)).type, 'Bug')
  await read(SESSION)
  assert.equal((await ask('POST /v1/tickets/drafts/{draftId}/versions', save)).status, 201, 'the writer has seen it, so what it sends now is meant')
})

test('Start works when the last agent started just before the clock was set back and is gone', async () => {
  const { ask, refused, m } = await open()
  const start = ['POST /v1/tickets/{ticketKey}/agents', { params: { ticketKey: 'ENG-1' }, body: { role: 'work' } }] as const
  m.links['ENG-1'] = { work: { name: 'x', at: Date.now(), jobId: 'job-1' } }
  assert.deepEqual(await refused(...start), [409, 'starting', []])
  m.links['ENG-1'] = { work: { name: 'x', at: Date.now() + 3_600_000, jobId: 'job-1' } }
  assert.equal((await ask(...start)).status, 200)
})
