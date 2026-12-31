import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { SPELLINGS } from '../fuzz/spellings.mjs'
import { check, operationOf, resolve, spec } from './openapi.mjs'
import { world } from './world.mjs'
import { pullUrl } from '../fixtures/names.ts'

let w
let d
let mcp

before(async () => {
  w = await world()
  d = await w.dominusd()
  mcp = { authorization: `Bearer ${readFileSync(join(w.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()}`, 'dominus-caller': String(w.monPid) }
})
after(async () => {
  await w?.close()
})

async function call(method, path, body, headers) {
  const res = await d.call(method, path, body, headers)
  if (operationOf(method, path)) assert.deepEqual(check(method, path, res), [], `${method} ${path}`)
  return res
}
const statuses = async list => Object.fromEntries(await Promise.all(list.map(async ([method, path, body]) => [`${method} ${path} ${JSON.stringify(body) ?? ''}`.slice(0, 120), (await call(method, path, body)).status])))
const allAre = (got, status) => assert.deepEqual(got, Object.fromEntries(Object.keys(got).map(k => [k, status])))

test('however an approve route is spelled, the MCP token and no token are refused, and nothing is approved', async () => {
  const pending = async () => (await call('GET', '/v1/proposals')).body.proposals.map(p => [p.id, p.status])
  const had = await pending()
  for (const path of ['/v1/proposals/1003-retry/approve', '/v1/proposals/1003-retry/reject'])
    for (const [name, spell] of SPELLINGS) {
      assert.equal((await d.call('POST', spell(path), {}, mcp)).status, 403, `${name}: ${spell(path)}`)
      assert.equal((await d.call('POST', spell(path), {}, { authorization: '' })).status, 401, `${name}: ${spell(path)}`)
    }
  assert.deepEqual(await pending(), had)
})

test('a path that isn’t served is 404 or 405 only to a token that may know', async () => {
  for (const [method, path, status] of [['GET', '/v1/nothing', 404], ['DELETE', '/v1/health', 405], ['DELETE', '/v1/tokens/%zz', 400]]) {
    assert.equal((await d.call(method, path)).status, status)
    assert.equal((await d.call(method, path, undefined, mcp)).status, 403)
    assert.equal((await d.call(method, path, undefined, { authorization: '' })).status, 401)
  }
  assert.equal((await d.call('GET', '/v1/nothing', undefined, mcp)).body.title, 'No such route')
  assert.equal((await call('GET', '/v1/health', undefined, { ...mcp, 'dominus-caller': '0' })).status, 200)
})

test('history: an id that is a name every object has is no agent', async () => {
  for (const id of ['__proto__', 'constructor', 'toString'])
    allAre(await statuses([['GET', `/v1/agents/${id}/transcript`], ['GET', `/v1/history/${id}/links`], ['POST', `/v1/history/${id}/reopen`, {}], ['DELETE', `/v1/history/${id}`]]), 404)
  assert.equal((await call('GET', '/v1/history?ids=constructor')).status, 200)
})

test('a folder no file system could hold is not a folder, never a crash', async () => {
  const file = join(w.root, 'a-file')
  writeFileSync(file, '')
  const long = 'x'.repeat(100_000)
  for (const folder of ['a\0b', long, file]) {
    assert.equal((await call('POST', '/v1/agents', { folder, prompt: 'x' })).status, 422)
    const made = await call('POST', '/v1/todos', { title: 'Odd folder', folder })
    assert.equal(made.status, 201)
    assert.equal(made.body.repo, 'none')
  }
  assert.equal((await call('GET', '/v1/folders/check?path=a%00b')).body.exists, false)
  assert.equal((await call('GET', '/v1/folders/check')).status, 422)
  assert.equal((await call('GET', `/v1/folders/check?path=${'x'.repeat(5000)}`)).body.exists, false)
  assert.equal((await call('POST', '/v1/tickets/drafts', { ask: 'x', repo: `/${long}` })).status, 409)
})

test('the Hub: a widget with no place is refused', async () => {
  const wide = { x: 0, y: 0, w: 5, h: 5 }
  for (const widget of [{ id: 'a', type: 'notes' }, { id: 'a', type: 'unknown', narrow: wide }, { id: 'a', type: 'notes', wide: null }]) assert.equal((await call('PUT', '/v1/hub', { version: 1, widgets: [widget] })).status, 422)
})

test('a query value of the wrong type is refused before anything runs', async () => {
  assert.equal((await call('POST', '/v1/todos/handoff?wait=1', { todoIds: ['b2'] })).status, 422)
  assert.notEqual((await call('POST', '/v1/todos/handoff', { todoIds: ['b2'] })).body.type, 'handing-off')
  await d.call('POST', '/v1/prs/refresh?wait=true')
  const started = w.calls('claude-calls').filter(c => c.args[0] === '--session-id').length
  allAre(
    await statuses([
      ['POST', '/v1/prs/refresh?wait=1'],
      ['POST', '/v1/agents?wait=', { isBlank: true }],
      ['POST', '/v1/agents/restart-stopped?wait=yes', {}],
      ['GET', '/v1/todos?done=no'],
      ['GET', '/v1/events?changes=maybe'],
      ['DELETE', '/v1/todos/a1?ifFiling=1'],
      ['GET', '/v1/tickets/fields?fresh=x'],
      ['GET', '/v1/logs/status?reach=x'],
      ['GET', '/v1/logs/context?chatId=local&since=x'],
      ['GET', '/v1/history?limit=0'],
      ['GET', '/v1/history?limit=5001'],
      ['GET', '/v1/history?ids=a&helpers=2'],
      ['GET', '/v1/folders?limit=1e1'],
      ['GET', '/v1/folders/inside?path=/&files=x'],
      ['GET', '/v1/approval-history?whole=1'],
      ['GET', '/v1/agents/s-done/transcript?limit=x'],
    ]),
    422,
  )
  assert.equal(w.calls('claude-calls').filter(c => c.args[0] === '--session-id').length, started)
  assert.equal((await call('GET', '/v1/todos')).body.todos.some(t => t.id === 'a1'), true)
})

test('a body field of the wrong type is refused, not dropped', async () => {
  const images = [{ n: 1, path: '' }]
  assert.equal((await call('POST', '/v1/tickets/refresh?wait=true')).status, 200)
  const made = await call('POST', '/v1/tickets/drafts', { ask: 'Limit the exports' })
  assert.equal(made.status, 201, JSON.stringify(made.body))
  const draft = made.body.id
  assert.equal((await call('GET', '/v1/tickets/boards')).body.boards[0].id, '42')
  const pane = time => ({ panes: [{ place: 'local', time }] })
  allAre(
    await statuses([
      ['POST', '/v1/todos', { title: 'x', images }],
      ['POST', '/v1/todos', { title: 'x', images: {} }],
      ['PATCH', '/v1/todos/a1', { images: [null] }],
      ['PATCH', '/v1/todos/a1', { root: 1 }],
      ['PATCH', '/v1/todos/a1', { paneServer: 1 }],
      ['POST', '/v1/todos/file', { text: 'x', images }],
      ['POST', '/v1/agents', { folder: w.root, prompt: 'x', images }],
      ['POST', '/v1/proposals/1003-retry/approve', { images: Array(21).fill('/a.png') }],
      ['POST', '/v1/agents/s-done/close', { how: false }],
      ['POST', '/v1/agents/s-done/close', { place: 'x'.repeat(81) }],
      ['POST', `/v1/tickets/drafts/${draft}/notes`, { text: 'x', quote: ['x'] }],
      ['POST', '/v1/monitors', { prUrls: [pullUrl(77)], watch: [] }],
      ['PUT', '/v1/tickets/board', { boardId: '42', project: {} }],
      ['PUT', '/v1/tickets/board', { boardId: '42', name: 1 }],
      ['PUT', '/v1/jira', { token: null, constructor: [] }],
      ['PUT', '/v1/logs/chats/local/view', pane({ mode: 'live', from: [] })],
      ['PUT', '/v1/logs/chats/local/view', pane({ mode: 'live', to: 1.5 })],
      ['PUT', '/v1/logs/chats/local/view', pane(1)],
    ]),
    422,
  )
  allAre(await statuses([['POST', '/v1/agents/restart-stopped', []], ['POST', '/v1/agents/restart-stopped', 'x']]), 400)
  assert.equal((await d.call('POST', '/v1/images?for=nobody', Buffer.from('x'), { 'content-type': 'image/png' })).status, 422)
  assert.equal((await d.call('POST', '/v1/images?for=ticket', Buffer.from('x'), { 'content-type': 'image/png' })).status, 201)
})

test('a text over its limit is refused, even when the part over it is blank', async () => {
  const over = most => `\r${'x'.repeat(most)}`
  allAre(
    await statuses([
      ['POST', '/v1/watchers', { prompt: over(4000) }],
      ['POST', '/v1/logs/comments', { chatId: 'local', selection: 'x', text: over(4000) }],
    ]),
    422,
  )
})

test('approving with more pictures than a comment takes is refused, and the proposal stays', async () => {
  const path = '/v1/proposals/1002-reply-ci/approve'
  const r = await call('POST', path, { images: Array(21).fill('a.png') })
  assert.deepEqual([r.status, r.body.errors?.map(e => e.field)], [422, ['images']])
  assert.equal((await d.get('/v1/proposals/1002-reply-ci')).body.status, 'pending')
})

test('a proposal with a field its kind doesn’t have is refused, and every field the spec gives it is known', async () => {
  for (const s of resolve(resolve(spec.paths['/v1/proposals'].post.requestBody).content['application/json'].schema).oneOf.map(resolve))
    for (const kind of s.properties.kind.enum ?? [s.properties.kind.const]) {
      const propose = async more => (await call('POST', '/v1/proposals', { kind, ...more }, mcp)).body
      assert.deepEqual((await propose({ extra: 1 })).errors?.map(e => e.field).sort(), [...s.required.filter(f => f !== 'kind'), 'extra'].sort(), kind)
      const fields = Object.fromEntries(Object.keys(s.properties).filter(k => k !== 'kind').map(k => [k, null]))
      assert.doesNotMatch(JSON.stringify(await propose(fields)), /is not a field/, kind)
    }
})

test('a refusal says what would be taken: the kinds, a comment’s id, a login’s host', async () => {
  const title = async (path, body, as) => (await call('POST', path, body, as)).body.title
  assert.match(await title('/v1/proposals', { kind: 'rebase' }, mcp), /^kind must be one of reply, push, open, retry, manual, deploy, move, comment, general, delete, resolve, jira, notice$/)
  assert.equal(await title('/v1/proposals', { kind: 'worktree' }, mcp), 'Only Dominus itself proposes a worktree')
  assert.equal(await title('/v1/proposals', { kind: 'delete', prUrl: pullUrl(77), commentId: 'ic:7', context: 'x' }, mcp), 'Not a comment id from list_posted_comments: ic:7')
  assert.equal(await title('/v1/logins/check?cli=gh&host=a%20b', {}), 'host is a hostname')
})

test('a null or misspelled field never widens what is hit', async () => {
  const pipe = (await d.get('/v1/pipelines')).body.pipelines[0]
  const actions = `/v1/pipelines/${encodeURIComponent(pipe.key)}/actions`
  allAre(
    await statuses([
      ['POST', actions, { action: 'cancel', jobId: null }],
      ['POST', actions, { action: 'cancel', jobID: '9000' }],
      ['POST', actions, { action: 'retry', jobid: '9000' }],
      ['POST', '/v1/agents/restart-stopped', { agentIds: null }],
      ['POST', '/v1/agents/restart-stopped', { ids: ['a'] }],
      ['POST', '/v1/proposals/1001-push-gizmo/approve', { drop: null }],
      ['POST', '/v1/proposals/1001-push-gizmo/approve', { dropped: ['x'] }],
      ['POST', '/v1/agents/s-done/close', { hwo: 'tab' }],
      ['DELETE', '/v1/todos/a1?ifFilling=true'],
    ]),
    422,
  )
})
