import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d

async function call(method, path, body, headers) {
  const res = await d.call(method, path, body, headers)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
const get = path => call('GET', path)
const post = (path, body = {}) => call('POST', path, body)
const put = (path, body) => call('PUT', path, body)
const del = path => call('DELETE', path)

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('ticket drafts: Create ticket starts a read-only writer, notes and edits wait for its draft, and only its writer saves', async () => {
  await call('POST', '/v1/tickets/refresh?wait=true')
  const fields = (await get('/v1/tickets/fields')).body
  assert.equal(fields.project, 'ENG')
  assert.deepEqual(fields.types.map(t => t.name), ['Story'])
  assert.deepEqual(fields.sprints.map(s => s.name), ['Sprint 42'])
  assert.deepEqual(fields.teams, [{ id: '36885b3c-1bf0-4f85-a357-c5b858c31de4', name: 'Payments' }])
  assert.deepEqual(fields.types[0].fields.map(f => [f.name, f.kind]), [['Priority', undefined], ['Team', 'team'], ['Sprint Team', 'choice']])
  assert.equal((await call('PATCH', '/v1/settings', { 'jira.teamId': '36885b3c-1bf0-4f85-a357-c5b858c31de4', 'jira.fieldDefaults': ['customfield_10050=7'] })).status, 200)
  assert.deepEqual((await get('/v1/tickets/fields')).body.defaults, { customfield_10001: '36885b3c-1bf0-4f85-a357-c5b858c31de4', customfield_10050: '7' })
  const made = await post('/v1/tickets/drafts', { ask: 'show how long a gate waited' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const id = made.body.id
  assert.equal(made.body.state, 'writing')
  const argv = (await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes(`write draft ${id}`), 'draft writer')).args
  assert.match(argv.at(-1), new RegExp(`^/dominus:ticket-write write draft ${id}\\n`))
  assert.match(argv.at(-1), /Asked: show how long a gate waited/)
  const settings = JSON.parse(readFileSync(argv[argv.indexOf('--settings') + 1], 'utf8'))
  assert.equal(settings.env.DOMINUS_READ_ONLY, '1')
  const listed = (await get('/v1/tickets/drafts')).body
  assert.deepEqual([listed.drafts.map(x => x.id), listed.unseen], [[id], 0])
  assert.equal((await get(`/v1/tickets/drafts/${id}`)).body.ask, 'show how long a gate waited')
  assert.equal((await put(`/v1/tickets/drafts/${id}`, { version: 0, body: 'x' })).status, 409)
  assert.equal((await put(`/v1/tickets/drafts/${id}`, { version: 0, fields: { custom: { summary: 'x' } } })).status, 422)
  const noted = await call('POST', `/v1/tickets/drafts/${id}/notes?wait=true`, { text: 'mention the drawer too' })
  assert.equal(noted.body.isOk, true, noted.body.message)
  const replied = await call('POST', `/v1/tickets/drafts/${id}/notes?wait=true`, { text: 'on the card too', replyTo: listed.drafts[0].id })
  assert.deepEqual([replied.body.isOk, replied.body.message], [false, `no note ${id} on ${id} to reply to`])
  const elsewhere = await call('POST', `/v1/tickets/drafts/${id}/notes?wait=true`, { text: 'on v9', version: 9 })
  assert.deepEqual([elsewhere.body.isOk, elsewhere.body.message], [false, `no version 9 of ${id}`])
  const root = (await get(`/v1/tickets/drafts/${id}`)).body.notes[0].id
  assert.equal((await call('POST', `/v1/tickets/drafts/${id}/notes?wait=true`, { text: 'on the card too', replyTo: root })).body.isOk, true)
  assert.deepEqual((await get(`/v1/tickets/drafts/${id}`)).body.notes.map(n => [n.text, n.replyTo ?? '']), [['mention the drawer too', ''], ['on the card too', root]])
  const filed = await call('POST', `/v1/tickets/drafts/${id}/file?wait=true`, { version: 0 })
  assert.equal(filed.body.isOk, false)
  const token = readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()
  const mcp = { authorization: `Bearer ${token}`, 'dominus-caller': String(w.monPid) }
  const theirs = await call('POST', `/v1/tickets/drafts/${id}/versions`, { version: 0, title: 'T', body: 'b' }, mcp)
  assert.deepEqual([theirs.status, theirs.body.type], [403, 'not-yours'])
  assert.equal((await call('GET', `/v1/tickets/drafts/${id}`, undefined, mcp)).status, 404)
  assert.equal((await call('GET', `/v1/tickets/fields?draftId=${id}`, undefined, mcp)).status, 404)
  assert.equal((await post('/v1/tickets/drafts', { ask: ' ' })).status, 422)
  assert.equal((await post('/v1/tickets/drafts', { ask: 'x', images: ['/etc/passwd'] })).status, 422)
  assert.equal((await get(`/v1/tickets/drafts/${id}/images/0`)).status, 404)
  assert.equal((await get(`/v1/tickets/drafts/${id}/versions/1`)).status, 404)
  assert.equal((await call('GET', `/v1/tickets/drafts/${id}/versions/1`, undefined, mcp)).status, 403)
  assert.equal((await call('PUT', `/v1/tickets/drafts/${id}/marks`, { isSeen: true })).status, 204)
  assert.equal((await del(`/v1/tickets/drafts/${id}`)).status, 204)
  assert.equal((await get(`/v1/tickets/drafts/${id}`)).status, 404)
})

test('a hosted draft writer reads and saves its own draft', async () => {
  const { id } = (await post('/v1/tickets/drafts', { ask: 'let the writer in' })).body
  const { args } = await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes(`write draft ${id}`), 'draft writer')
  const end = Date.now() + 10_000
  let writer
  while (!writer && Date.now() < end) {
    writer = (await d.get('/v1/snapshot')).body.agents.find(a => a.id === args[1] && a.jobId)
    if (!writer) await sleep(100)
  }
  assert.equal(writer?.kind, 'bg')
  const token = readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()
  const session = JSON.parse(readFileSync(join(w.box.claude, 'sessions', `${args[1]}.json`), 'utf8'))
  const mcp = { authorization: `Bearer ${token}`, 'dominus-caller': String(session.pid) }
  assert.equal((await call('GET', `/v1/tickets/drafts/${id}`, undefined, mcp)).status, 200)
  const saved = await call('POST', `/v1/tickets/drafts/${id}/versions`, { version: 0, title: '[api] Let the writer in', body: 'As a user' }, mcp)
  assert.ok(saved.status < 300, JSON.stringify(saved.body))
  assert.equal((await del(`/v1/tickets/drafts/${id}`)).status, 204)
})

test('a session asked for a ticket saves it as a draft it owns, and no writer agent starts', async () => {
  const token = readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()
  const mcp = { authorization: `Bearer ${token}`, 'dominus-caller': String(w.monPid) }
  const starts = () => w.calls('claude-calls').filter(c => c.args[0] === '--session-id').length
  const had = starts()
  const written = { title: '[api] Limit the exports', body: 'As a user', why: 'Assumed 100 rows' }
  assert.equal((await post('/v1/tickets/session-drafts', written)).body.type, 'unknown-caller')
  assert.equal((await call('POST', '/v1/tickets/session-drafts', { ...written, repo: '/no/such/repo' }, mcp)).status, 422)
  assert.equal((await call('POST', '/v1/tickets/session-drafts', { title: 'x' }, mcp)).status, 422)
  const made = await call('POST', '/v1/tickets/session-drafts', written, mcp)
  assert.deepEqual([made.status, made.body.version, made.body.state], [201, 1, 'ready'], JSON.stringify(made.body))
  const { id } = made.body
  const draft = (await get('/v1/tickets/drafts')).body.drafts.find(x => x.id === id)
  assert.deepEqual([draft.title, draft.versions[0].why, draft.writer.isSession, draft.isUnseen], [written.title, written.why, true, true])
  assert.match(draft.repo, /\/projects\/api$/)
  assert.ok((await d.get('/v1/snapshot')).body.notes.some(n => n.title === 'Ticket draft ready to review' && n.message === written.title))
  assert.equal((await call('GET', `/v1/tickets/drafts/${id}`, undefined, mcp)).status, 200)
  assert.equal((await call('GET', `/v1/tickets/fields?draftId=${id}`, undefined, mcp)).body.project, 'ENG')
  assert.equal((await call('POST', `/v1/tickets/drafts/${id}/versions`, { ...written, version: 1, body: 'As an admin' }, mcp)).status, 201)
  assert.equal((await call('POST', `/v1/tickets/drafts/${id}/notes?wait=true`, { text: 'Say which exports' })).body.isOk, true)
  const told = await w.waitCall(c => c.args[0] === '--resume' && c.args[1] === 's-mon', 'the session told')
  assert.equal(told.args.length, 3, 'only a message: any launch flag would start the session anew')
  assert.match(told.args[2], new RegExp(`note on your ticket draft ${id}`))
  assert.equal((await get(`/v1/tickets/drafts/${id}`)).body.writer.isSession, true)
  assert.equal(starts(), had)
  assert.equal((await del(`/v1/tickets/drafts/${id}`)).status, 204)
})
