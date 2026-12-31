import assert from 'node:assert/strict'
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { BOUND_ROUTES } from '../../backend/server/auth.ts'
import { asker } from './ask.mjs'
import { check, operationOf, operations } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d
let call
let get
let post
let put
let del

before(async () => {
  w = await world({ pushesTo: 'github.com/jd/gizmo' })
  d = await w.dominusd()
  ;({ call, get, post, put, del } = asker(d))
})
after(async () => {
  await w?.close()
})

async function refused(o, headers) {
  const path = o.path.replace(/\{\w+\}/g, 'x')
  const res = await d.call(o.method, path, o.method === 'GET' || o.method === 'DELETE' ? undefined : {}, headers)
  assert.deepEqual(check(o.method, path, res), [], `${o.method} ${path} answered ${res.status}`)
  return res
}
const http = operations.filter(o => o.path !== '/v1/events')

test('tokens: your token is yours alone, and every operation but health wants one', async () => {
  const file = join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'api.token')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.match(readFileSync(file, 'utf8'), /^[\w-]{40,}\n$/)
  for (const o of http) {
    const none = await refused(o, { authorization: '' })
    const wrong = await refused(o, { authorization: 'Bearer not-a-token' })
    if (o.path === '/v1/health') {
      assert.equal(none.status, 200)
      continue
    }
    assert.deepEqual([none.status, wrong.status], [401, 401], `${o.method} ${o.path}`)
    assert.equal(none.body.type, 'unauthorized')
  }
  assert.equal((await call('GET', '/v1/events', undefined, { authorization: '' })).status, 401)
})

test('tokens: a minted one reads and acts, and is refused what goes out under your name', async () => {
  const minted = await post('/v1/tokens', { name: 'mcp', scopes: ['read', 'act'] })
  assert.equal(minted.status, 201)
  const agent = { authorization: `Bearer ${minted.body.token}` }
  for (const o of http) {
    const scope = o.op['x-scope']
    if (scope === 'read' || scope === 'act' || scope === 'public') continue
    const r = await refused(o, agent)
    assert.equal(r.status, 403, `${o.method} ${o.path} (${scope})`)
    assert.equal(r.body.type, 'forbidden')
  }
  assert.equal((await d.call('GET', '/v1/snapshot', undefined, agent)).status, 200)
  assert.equal((await post('/v1/tokens', { name: 'x', scopes: ['approve'] })).status, 422)
  assert.equal((await post('/v1/tokens', { name: 'x', scopes: [] })).status, 422)
  assert.equal((await post('/v1/tokens', { name: 'x'.repeat(81), scopes: ['read'] })).status, 422)
  assert.equal((await refused(operationOf('POST', '/v1/tokens'), agent)).status, 403)
  const listed = (await get('/v1/tokens')).body.tokens
  assert.deepEqual(listed.map(t => [t.name, t.scopes]), [['mcp', ['read', 'act']]])
  assert.ok(!JSON.stringify(listed).includes(minted.body.token))
  assert.equal((await del('/v1/tokens/mcp')).status, 204)
  assert.equal((await d.call('GET', '/v1/snapshot', undefined, agent)).status, 401)
  assert.equal((await del('/v1/tokens/mcp')).status, 404)
})

test("tokens: the MCP server's token is bound to its caller, reaches only its tools' routes, and sees only its own agent's proposals and notes", async () => {
  const file = join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const auth = { authorization: `Bearer ${readFileSync(file, 'utf8').trim()}` }
  const mcp = { ...auth, 'dominus-caller': String(w.monPid) }
  for (const o of http.filter(o => !BOUND_ROUTES.has(`${o.method} ${o.path}`))) {
    const r = await refused(o, mcp)
    assert.deepEqual([r.status, r.body.type], [403, 'forbidden'], `${o.method} ${o.path}`)
  }
  assert.equal((await call('GET', '/v1/events', undefined, mcp)).status, 403)
  for (const caller of [undefined, 'x', '1', w.env.E2E_AGENT_PID]) {
    const r = await call('GET', '/v1/snapshot', undefined, caller ? { ...auth, 'dominus-caller': caller } : auth)
    assert.deepEqual([r.status, r.body.type], [403, 'unknown-caller'], String(caller))
  }
  assert.deepEqual([(await put('/v1/flags', { flags: [] })).body.type, (await call('POST', '/v1/mcp/sessions', {}, mcp)).status], ['unknown-caller', 201])

  const closed = join(w.box.env.XDG_STATE_HOME, 'dominus')
  w.box.write(join(closed, 'approvals', '1008-retry-mon.json'), { id: '1008-retry-mon', kind: 'retry', status: 'pending', at: Date.now(), title: 'Yours', claude_session: 's-mon' })
  w.box.write(join(closed, 'approvals', '1009-reply-perm.json'), { id: '1009-reply-perm', kind: 'reply', status: 'pending', at: Date.now(), title: 'Not yours', claude_session: 's-perm' })
  w.box.write(join(closed, 'notes', 'note-perm.json'), { title: 'Not yours', message: 'flaky', session: 's-perm', pane: '', at: Date.now() })
  try {
    const all = (await get('/v1/snapshot')).body
    assert.ok(all.proposals.some(p => p.id === '1009-reply-perm'))
    assert.equal(all.notes.find(n => n.file === 'note-perm')?.agentId, 's-perm')
    const mine = (await call('GET', '/v1/snapshot', undefined, mcp)).body
    assert.equal(mine.agents.length, all.agents.length)
    assert.deepEqual(mine.counts, all.counts)
    assert.ok(mine.proposals.some(p => p.id === '1008-retry-mon'))
    assert.ok(mine.proposals.every(p => p.agentId === 's-mon'))
    assert.ok(mine.handed.every(p => p.agentId === 's-mon'))
    assert.ok(!mine.notes.some(n => n.file === 'note-perm'))
    const listed = (await call('GET', '/v1/proposals', undefined, mcp)).body
    assert.deepEqual(listed.proposals.map(p => p.id), mine.proposals.map(p => p.id))
    assert.equal((await call('GET', '/v1/proposals/1009-reply-perm', undefined, mcp)).status, 404)
    assert.equal((await call('GET', '/v1/proposals/1008-retry-mon', undefined, mcp)).status, 200)
    assert.equal((await call('DELETE', '/v1/notes/note-perm', undefined, mcp)).status, 404)
    assert.ok(readdirSync(join(closed, 'notes')).includes('note-perm.json'))

    const made = await call('POST', '/v1/notes', { title: 'gizmo #77', message: 'Pipeline failed\non test:unit', detail: 'failed "CI" on main', url: 'https://gitlab.com/gizmo/-/pipelines/9' }, mcp)
    assert.deepEqual([made.status, made.body.message, made.body.detail, made.body.url], [201, 'Pipeline failed on test:unit', 'failed "CI" on main', 'https://gitlab.com/gizmo/-/pipelines/9'])
    const written = JSON.parse(readFileSync(join(closed, 'notes', `${made.body.id}.json`), 'utf8'))
    assert.deepEqual([written.session, written.title], ['s-mon', 'gizmo #77'])
    const shown = (await call('GET', '/v1/snapshot', undefined, mcp)).body.notes.find(n => n.file === made.body.id)
    assert.deepEqual([shown?.detail, shown?.url], ['failed "CI" on main', 'https://gitlab.com/gizmo/-/pipelines/9'])
    assert.equal((await call('DELETE', `/v1/notes/${made.body.id}`, undefined, mcp)).status, 204)
    for (const body of [{ title: 't', message: 'm', session: 's-perm' }, { title: 'x'.repeat(121), message: 'm' }, { title: 't', message: '' }, { message: 'm' }, { title: 't', message: 'm', url: 'file:///etc/passwd' }, { title: 't', message: 'm', detail: 'd'.repeat(501) }]) {
      assert.equal((await call('POST', '/v1/notes', body, mcp)).status, 422, JSON.stringify(body))
    }
    const yours = await post('/v1/notes', { title: 't', message: 'm' })
    assert.deepEqual([yours.status, yours.body.type], [403, 'unknown-caller'])
  } finally {
    rmSync(join(closed, 'approvals', '1008-retry-mon.json'), { force: true })
    rmSync(join(closed, 'approvals', '1009-reply-perm.json'), { force: true })
    rmSync(join(closed, 'notes', 'note-perm.json'), { force: true })
  }
})
