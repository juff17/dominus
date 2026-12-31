import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { asAgentOf, asker, until } from './ask.mjs'
import { world } from './world.mjs'

let w
let api

before(async () => {
  w = await world()
  api = asker(await w.dominusd())
})
after(async () => {
  await w?.close()
})

const posted = part => w.calls('jira-calls').filter(c => c.method === 'POST' && c.url.includes(part))
const starts = () => w.calls('claude-calls').filter(c => c.args[0] === '--session-id').length

test('a rule about columns needs the board read first', async () => {
  const r = await api.put('/v1/automations/jira/column', { rules: [] })
  assert.deepEqual([r.status, r.body.type], [409, 'no-board'])
  assert.equal((await api.post('/v1/tickets/refresh?wait=true')).body.isOk, true)
  assert.equal((await api.put('/v1/automations/jira/column', { rules: [] })).status, 200)
})

test('pick a board: it is saved, and read from Jira', async () => {
  const board = () => JSON.parse(readFileSync(w.env.AGENT_HUB_SETTINGS, 'utf8'))['jira.board']
  w.jiraSaid.set('/rest/agile/1.0/board/7', { body: { id: 7, name: 'Billing', location: { projectKey: 'ENG' } } })
  w.jiraSaid.set('/board/7/configuration', { body: { name: 'Billing', columnConfig: { columns: [{ name: 'To Do', statuses: [{ id: '1' }] }] } } })
  await api.put('/v1/tickets/board?wait=true', { boardId: '7', name: 'Billing', project: 'ENG' })
  assert.equal(board(), '7')
  w.jiraSaid.clear()
  const back = await api.put('/v1/tickets/board?wait=true', { boardId: '42' })
  assert.equal(back.body.isOk, true, back.body.message)
  assert.equal(board(), '42')
  assert.equal((await api.get('/v1/tickets')).body.board.id, '42')
})

test('when Jira fails, boards and fields say so', async () => {
  w.jiraSaid.set('/rest/agile/1.0/board?', { status: 500, body: { errorMessages: ['Jira is down'] } })
  w.jiraSaid.set('/createmeta/', { status: 500, body: { errorMessages: ['Jira is down'] } })
  try {
    for (const [path, type] of [['/v1/tickets/boards?q=Pay', 'jira-failed'], ['/v1/tickets/fields?fresh=true', 'tracker-failed']]) {
      const r = await api.get(path)
      assert.deepEqual([r.status, r.body.type], [409, type])
      assert.match(r.body.title, /Jira is down/)
    }
  } finally {
    w.jiraSaid.clear()
  }
})

test('the fields of a draft that is gone are not found, so no other board’s are offered for it', async () => {
  assert.equal((await api.get('/v1/tickets/fields?draftId=nope')).status, 404)
})

test('a ticket has one worker at a time, and a closed one is reopened in its own session', async () => {
  const path = '/v1/tickets/ENG-2/agents'
  const first = await api.post(`${path}?wait=true`, { role: 'work' })
  assert.equal(first.body.isOk, true, first.body.message)
  await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes('ENG-2'), 'the worker')
  const n = starts()
  assert.equal((await api.post(path, { role: 'work' })).status, 409)
  const id = await until('the worker on its ticket', async () => (await api.get('/v1/tickets')).body.tickets.find(x => x.key === 'ENG-2').agents.work)
  const second = await api.post(path, { role: 'work' })
  assert.deepEqual([second.status, second.body.type], [409, 'has-agent'])
  assert.equal((await api.post(`${path}/work/reopen`)).status, 409)
  assert.equal(starts(), n)

  assert.equal((await api.post(`/v1/agents/${id}/close`)).body.isOk, true)
  await until('it in History', async () => (await api.get(`/v1/history?ids=${id}`)).body.agents.length)
  const linkedAt = async () => (await api.get('/v1/tickets')).body.links['ENG-2'].work.at
  const was = await linkedAt()
  const again = await api.post(`${path}/work/reopen?wait=true`)
  assert.equal(again.body.isOk, true, again.body.message)
  assert.ok(await w.waitCall(c => c.args[0] === '--resume' && c.args[1] === id, 'the worker resumed'))
  assert.equal(starts(), n, 'a new session was started instead')
  assert.ok((await linkedAt()) > was, 'the ticket’s link wasn’t renewed')
})

test('a draft: the writer saves it, you edit and read each version, and filing sends exactly that to Jira once', async () => {
  const png = readFileSync(join(w.env.XDG_CACHE_HOME, 'claude-diagram-pane', 'login.png'))
  const image = (await api.call('POST', '/v1/images?for=ticket', png, { 'content-type': 'image/png' })).body.path
  const { id } = (await api.post('/v1/tickets/drafts', { ask: 'Limit the exports', images: [image] })).body
  const path = `/v1/tickets/drafts/${id}`
  const { args } = await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes(`write draft ${id}`), 'draft writer')
  await until('the writer on the board', async () => (await api.snapshot()).agents.find(a => a.id === args[1] && a.jobId))
  const writer = asAgentOf(w, JSON.parse(readFileSync(join(w.box.claude, 'sessions', `${args[1]}.json`), 'utf8')).pid)
  const save = body => api.call('POST', `${path}/versions`, body, writer)
  assert.equal((await save({ version: 0, title: ' ', body: 'x' })).status, 422)
  const saved = await save({ version: 0, title: '[api] Limit exports', body: 'As a partner' })
  assert.deepEqual([saved.status, saved.body.version, saved.body.state], [201, 1, 'ready'])
  const unseen = async () => (await api.get('/v1/tickets/drafts')).body.unseen
  assert.equal(await unseen(), 1)
  assert.equal((await api.put(`${path}/marks`, { isSeen: true })).status, 204)
  assert.equal(await unseen(), 0)
  assert.equal((await api.put(`${path}/marks`, { isSeen: false })).status, 422)
  const stale = await save({ version: 0, title: 'Mine', body: 'over yours' })
  assert.deepEqual([stale.status, stale.body.type], [409, 'stale'])

  const edited = await api.put(path, { version: 1, title: '[api] Limit exports per tenant', fields: { type: '10001', labels: ['exports'], custom: { customfield_10050: '7' } } })
  assert.deepEqual([edited.status, edited.body.version, edited.body.fields.labels], [200, 2, ['exports']])
  assert.equal((await api.put(path, { version: 1, title: 'Older' })).body.type, 'stale')
  const versions = await Promise.all([1, 2].map(async n => (await api.get(`${path}/versions/${n}`)).body))
  assert.deepEqual(versions.map(v => [v.n, v.by, v.title, v.body]), [[1, 'agent', '[api] Limit exports', 'As a partner'], [2, 'you', '[api] Limit exports per tenant', 'As a partner']])
  const shown = await api.get(`${path}/images/0`)
  assert.deepEqual([shown.type, shown.raw], ['image/png', png])

  const file = version => api.post(`${path}/file?wait=true`, { version })
  assert.equal((await file(1)).body.isOk, false, 'an older version than the one on screen was filed')
  assert.deepEqual(posted('/rest/api/2/issue'), [])
  w.jiraSaid.set('/rest/api/2/issue', { status: 400, body: { errors: { labels: 'Labels are closed' } } })
  const refused = await file(2)
  w.jiraSaid.clear()
  assert.equal(refused.body.isOk, false)
  assert.match(refused.body.message, /Labels are closed/)
  assert.equal((await api.get(path)).body.state, 'refused')

  const before = posted('/rest/api/2/issue').length
  let answer = () => {}
  w.jiraSaid.set('/rest/api/2/issue', { body: { key: 'ENG-50' }, after: new Promise(r => (answer = () => r(undefined))) })
  const filing = file(2)
  await until('Jira asked to make it', () => posted('/rest/api/2/issue').length > before)
  const busy = await api.del(path)
  assert.deepEqual([busy.status, busy.body.type], [409, 'filing'])
  answer()
  const filed = await filing
  w.jiraSaid.clear()
  assert.deepEqual([filed.body.isOk, filed.body.message], [true, 'Submitted as ENG-50'])
  const [made, ...more] = posted('/rest/api/2/issue').slice(before)
  const { fields } = made.body
  assert.deepEqual([made.url, fields.project, fields.issuetype, fields.summary, fields.labels, fields.customfield_10050], ['/rest/api/2/issue', { key: 'ENG' }, { id: '10001' }, '[api] Limit exports per tenant', ['exports'], { id: '7' }])
  assert.match(fields.description, /^As a partner/)
  assert.deepEqual(more.map(c => c.url), ['/rest/api/2/issue/ENG-50/attachments'])
  assert.deepEqual(posted('/sprint/').map(c => [c.url, c.body]), [['/rest/agile/1.0/sprint/8/issue', { issues: ['ENG-50'] }]])

  const after = (await api.get(path)).body
  assert.deepEqual([after.state, after.filed.key], ['filed', 'ENG-50'])
  assert.equal((await file(2)).body.isOk, false)
  assert.equal((await api.del(path)).body.type, 'filed')
  assert.equal(posted('/rest/api/2/issue').length, before + 2, 'the ticket was made twice')
})

async function restingWriter(ask) {
  const { id } = (await api.post('/v1/tickets/drafts', { ask })).body
  const { args } = await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes(`write draft ${id}`), 'draft writer')
  const session = join(w.box.claude, 'sessions', `${args[1]}.json`)
  await until('the writer on the board', async () => (await api.snapshot()).agents.find(a => a.id === args[1]))
  const was = JSON.parse(readFileSync(session, 'utf8'))
  const saved = await api.call('POST', `/v1/tickets/drafts/${id}/versions`, { version: 0, title: `[api] ${ask}`, body: 'x' }, asAgentOf(w, was.pid))
  assert.equal(saved.status, 201)
  w.box.write(session, { ...was, status: 'idle', statusUpdatedAt: Date.now() })
  await until('the writer waiting', async () => (await api.get(`/v1/tickets/drafts/${id}`)).body.writer.state === 'waiting')
  return { id, session: args[1] }
}

test('a note on a draft whose writer is resting brings that writer back', async () => {
  const { id, session } = await restingWriter('Round the totals')
  assert.equal((await api.post(`/v1/tickets/drafts/${id}/notes?wait=true`, { text: 'Half up' })).body.isOk, true)
  const back = await w.waitCall(c => c.args[0] === '--resume' && c.args[1] === session, 'the writer resumed')
  assert.match(back.args.at(-1), new RegExp(`revise draft ${id}`))
})

test('a note whose writer can’t start says it is saved, so it isn’t sent twice', async () => {
  const { id } = await restingWriter('Round the taxes')
  const config = join(w.env.CLAUDE_CONFIG_DIR, '.claude.json')
  const trusted = readFileSync(config, 'utf8')
  writeFileSync(config, '{}')
  try {
    const { body } = await api.post(`/v1/tickets/drafts/${id}/notes?wait=true`, { text: 'Half down' })
    assert.deepEqual([body.isOk, body.tone], [true, 'warn'], body.message)
    assert.match(body.message, /^Your note is saved, but the writer didn’t start: Claude doesn’t trust/)
    assert.deepEqual((await api.get(`/v1/tickets/drafts/${id}`)).body.notes.map(n => n.text), ['Half down'])
  } finally {
    writeFileSync(config, trusted)
  }
})

test('rules and people: what doesn’t fit is refused and the saved rules stay', async () => {
  const rules = async () => (await api.get('/v1/automations')).body.rules
  const had = await rules()
  for (const bad of [{}, { rules: [{ id: 'r1' }] }, { rules: had.filter(r => r.app === 'gitlab' && r.event === 'flaky') }]) assert.equal((await api.put('/v1/automations/github/flaky', bad)).status, 422, JSON.stringify(bad).slice(0, 80))
  assert.deepEqual(await rules(), had)
  assert.equal((await api.post('/v1/automations/people', { app: 'svn', name: 'amy' })).status, 422)
})

test('people: a username GitHub knows is saved for the rules, one it doesn’t isn’t', async () => {
  const known = async () => (await api.get('/v1/automations')).body.people.github.map(p => p.name)
  w.forgeSays('gh/users_amy-r.json', { login: 'amy-r', type: 'User' })
  const missing = await api.post('/v1/automations/people', { app: 'github', name: 'nobody-r' })
  assert.equal(missing.body.status, 'missing')
  const found = await api.post('/v1/automations/people', { app: 'github', name: '@amy-r' })
  assert.deepEqual([found.body.status, found.body.name, found.body.isBot], ['found', 'amy-r', false])
  const names = await known()
  assert.deepEqual([names.includes('amy-r'), names.includes('nobody-r')], [true, false])
})
