import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { after, before, test } from 'node:test'
import { BOUND_ROUTES, UNWATCHED_ROUTE } from '../../backend/server/auth.ts'
import { QA_VALUES } from '../fixtures/names.ts'
import { asAgentOf, asker } from './ask.mjs'
import { nameOf, operationOf, operations, resolve } from './openapi.mjs'
import { world } from './world.mjs'

const WATCHER_ONLY = ['PATCH /v1/watchers/{watcherId}', 'POST /v1/reports', 'POST /v1/reports/{reportId}/updates']
const BYTES = { 'POST /v1/images': 'image/png', 'POST /v1/dictation/sessions/{dictationId}/audio': 'audio/l16' }
const GOOD = {
  'POST /v1/agents/{agentId}/chat': { text: 'x' },
  'POST /v1/agents/{agentId}/chat/choose': { id: 'x', n: 1 },
  'POST /v1/agents/{agentId}/chat/mode': { mode: 'auto' },
  'POST /v1/agents/{agentId}/chat/model': { effort: 'low' },
  'POST /v1/agents/{agentId}/chat/answers': { id: 'x', answers: [{ picks: [0], other: '' }] },
  'PATCH /v1/logs/comments/{commentId}': { state: 'resolved' },
  'PATCH /v1/reports/{reportId}': { isSeen: true },
  'PUT /v1/environments/{environmentId}': { name: 'QA', variables: QA_VALUES },
  'POST /v1/environments/use': { name: 'nobody' },
  'POST /v1/monitors/pr': { prUrls: ['https://github.com/nobody/nothing/pull/1'] },
  'POST /v1/todos/handoff': { todoIds: ['nobody'] },
  'PUT /v1/tickets/drafts/{draftId}': { version: 0, title: 'x' },
  'POST /v1/tickets/drafts/{draftId}/versions': { version: 0, title: 'x', body: 'x' },
  'PUT /v1/agents/{agentId}/marks': { isSeen: true },
  'PUT /v1/agents/{agentId}/close-when-merged': { isOn: true },
  'PUT /v1/agents/{agentId}/changes/viewed': { path: 'x' },
  'PUT /v1/agents/{agentId}/flags/reviewed': { id: 'x' },
  'PUT /v1/proposals/{proposalId}/marks': { reviewed: { flagId: 'x' } },
  'PUT /v1/proposals/{proposalId}/viewed': { path: 'x' },
  'PUT /v1/proposals/{proposalId}/flags/reviewed': { id: 'x' },
  'POST /v1/monitors': { prUrls: ['https://github.com/nobody/nothing/pull/1'] },
  'POST /v1/pipelines/{pipelineKey}/actions': { action: 'cancel' },
  'PUT /v1/pipelines/{pipelineKey}/marks': { isDismissed: true },
  'POST /v1/tickets/{ticketKey}/move': { columnId: 's3' },
  'POST /v1/tickets/{ticketKey}/agents': { role: 'work' },
  'POST /v1/tickets/drafts/{draftId}/notes': { text: 'x' },
  'POST /v1/tickets/drafts/{draftId}/file': { version: 0 },
  'PUT /v1/tickets/drafts/{draftId}/marks': { isSeen: true },
  'PUT /v1/prompts/{promptId}': { body: 'x' },
  'PUT /v1/automations/{app}/{event}': { rules: [] },
}
const ASKED = { 'GET /v1/agents/{agentId}/changes/diff': '?path=x', 'GET /v1/tickets/{ticketKey}/context': '?role=work' }

let w
let call
let mcp
let ids

const isWrite = o => o.method !== 'GET'
const names = (o, status) => String(status) in o.op.responses
const headersFor = o => (o.op['x-scope'] === 'propose' ? mcp : {})
const pathOf = (o, given = {}) => o.path.replace(/\{(\w+)\}/g, (_, k) => {
  const id = given[k] ?? (o.path.startsWith('/v1/history/') ? 's-past' : ids[k])
  assert.ok(id, `no id for ${k} of ${nameOf(o)}: add one to ids`)
  return encodeURIComponent(id)
})
const nobody = o => o.path.replace(/\{\w+\}/g, 'nobody')

const SAVED = ['hub.json', 'todos.json', 'flags', 'drafts', 'approvals', 'notes']

function filesIn(path) {
  if (!existsSync(path)) return []
  if (!statSync(path).isDirectory()) return [[path, readFileSync(path, 'base64')]]
  return readdirSync(path).sort().flatMap(f => filesIn(join(path, f)))
}
const kept = async () => {
  const folder = await w.exported()
  const files = [w.env.AGENT_HUB_SETTINGS, w.env.DOMINUS_ENV_FILE, join(w.env.XDG_CONFIG_HOME, 'dominus')]
  return {
    files: Object.fromEntries(files.flatMap(filesIn)),
    saved: Object.fromEntries(SAVED.flatMap(name => filesIn(join(folder, name))).map(([path, text]) => [relative(folder, path), text])),
    started: w.calls('claude-calls').filter(c => c.args[0] !== 'agents').map(c => c.args.slice(0, 2)),
    opened: w.calls('terminal-calls').length,
    sent: w.calls('forge-calls').filter(c => c.includes('-X')),
    jira: w.calls('jira-calls'),
  }
}

/** @param {(o: any) => boolean} which @param {(o: any) => Promise<any>} ask */
async function allAnswer(status, which, ask) {
  const had = await kept()
  const asked = operations.filter(o => !WATCHER_ONLY.includes(nameOf(o)) && which(o))
  assert.ok(asked.length > 10, `only ${asked.length} operations were asked`)
  const wrong = []
  for (const o of asked) {
    const res = await ask(o)
    if (res.status !== status) wrong.push(`${nameOf(o)} answered ${res.status} ${JSON.stringify(res.body).slice(0, 160)}`)
  }
  assert.deepEqual(wrong, [], `these should answer ${status}`)
  assert.deepEqual(await kept(), had, 'a refused request changed, started or sent something')
}

before(async () => {
  w = await world({ pushesTo: 'github.com/jd/gizmo' })
  call = asker(await w.dominusd()).call
  mcp = asAgentOf(w)
  assert.equal((await call('PATCH', '/v1/settings', { 'approvals.flags': true })).status, 200)
  assert.equal((await call('POST', '/v1/prs/refresh?wait=true')).body.isOk, true)
  assert.equal((await call('POST', '/v1/tickets/refresh?wait=true')).body.isOk, true)
  const pipe = (await call('GET', '/v1/pipelines')).body.pipelines.find(p => p.gates.length)
  const diagram = (await call('GET', '/v1/diagrams?agentId=s-done')).body.sessions[0].diagrams[0]
  const environment = (await call('POST', '/v1/environments', { name: 'QA', variables: QA_VALUES })).body
  const draft = (await call('POST', '/v1/tickets/drafts', { ask: 'Limit the exports' })).body
  await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes(`write draft ${draft.id}`), 'draft writer')
  ids = {
    agentId: 's-done', app: 'github', boardId: '42', chatId: 'local', commentId: 'c1', dictationId: 'x', event: 'flaky', gateKey: pipe.gates[0].key, jobId: '1', key: 'newAgent.task.model', monitorKey: 's-mon:t1', n: '0', noteId: 'note-1',
    pipelineKey: pipe.key, promptId: 'task', proposalId: '1001-push-gizmo', repoId: 'x', reportId: 'r1', role: 'work', ticketKey: 'ENG-2', todoId: 'a1', tokenName: 'reader', watcherId: 'w1',
    diagramId: diagram.id, environmentId: environment.id, draftId: draft.id,
  }
})
after(async () => {
  await w?.close()
})

test('a token that only reads is refused by every operation that does more, and nothing happens', async () => {
  const { token } = (await call('POST', '/v1/tokens', { name: 'reader', scopes: ['read'] })).body
  const reader = { authorization: `Bearer ${token}` }
  assert.equal((await call('GET', '/v1/agents', undefined, reader)).status, 200)
  await allAnswer(403, o => !['read', 'public'].includes(o.op['x-scope']), o => call(o.method, pathOf(o), o.op.requestBody ? {} : undefined, reader))
  assert.equal((await call('GET', '/v1/agents', undefined, reader)).status, 200, 'the token still stands')
})

test('the MCP server’s token with no agent behind it is refused by every route it reaches, and nothing happens', async () => {
  await allAnswer(403, o => BOUND_ROUTES.has(nameOf(o)) && o.op['x-scope'] !== 'public', async o => {
    const res = await call(o.method, pathOf(o), o.op.requestBody ? {} : undefined, { authorization: mcp.authorization })
    assert.equal(res.body.type, 'unknown-caller', nameOf(o))
    return res
  })
  const watcher = operationOf('PATCH', '/v1/watchers/w1')
  assert.equal((await call('PATCH', pathOf(watcher), {}, { authorization: mcp.authorization })).body.type, 'unknown-caller')
})

test('a path with a broken escape is refused', async () => {
  await allAnswer(400, o => names(o, 400) && o.path.includes('{'), o => call(o.method, o.path.replace(/\{\w+\}/g, '%zz'), o.op.requestBody ? {} : undefined, headersFor(o)))
})

test('an Idempotency-Key that can’t be read is refused before anything runs', async () => {
  await allAnswer(400, o => isWrite(o), o => call(o.method, pathOf(o), o.op.requestBody ? {} : undefined, { ...headersFor(o), ...(nameOf(o) === UNWATCHED_ROUTE ? mcp : {}), 'idempotency-key': 'two words' }))
})

test('a body that isn’t JSON is refused', async () => {
  await allAnswer(400, o => o.op.requestBody && !(nameOf(o) in BYTES), async o => {
    const res = await call(o.method, pathOf(o), Buffer.from('{not json'), headersFor(o))
    assert.equal(res.body.type, 'bad-json', nameOf(o))
    return res
  })
})

test('a body over the limit is refused', async () => {
  const json = Buffer.from(JSON.stringify({ text: 'x'.repeat(1 << 20) }))
  const bytes = Buffer.alloc((20 << 20) + 2)
  await allAnswer(413, o => names(o, 413), o => {
    const type = BYTES[nameOf(o)]
    return call(o.method, pathOf(o), type ? bytes : json, { ...headersFor(o), ...(type ? { 'content-type': type } : {}) })
  })
})

test('a wait that isn’t true or false is refused, and nothing starts', async () => {
  const waits = o => (o.op.parameters ?? []).map(resolve).some(p => p.in === 'query' && p.name === 'wait')
  await allAnswer(422, waits, async o => {
    const res = await call(o.method, `${pathOf(o)}?wait=maybe`, o.op.requestBody ? {} : undefined, headersFor(o))
    assert.deepEqual(res.body.errors?.map(e => e.field), ['wait'], nameOf(o))
    return res
  })
})

test('what isn’t there is not found', async () => {
  await allAnswer(404, o => names(o, 404) && (o.path.includes('{') || nameOf(o) in GOOD) && !/\/reopen$|\/dictation\//.test(o.path), o => call(o.method, `${nobody(o)}${ASKED[nameOf(o)] ?? ''}`, o.op.requestBody ? (GOOD[nameOf(o)] ?? {}) : undefined, headersFor(o)))
  for (const path of ['/v1/history/nobody/reopen', '/v1/tickets/ENG-99/agents/work/reopen']) assert.equal((await call('POST', path, path.includes('history') ? {} : undefined)).status, 404, path)
})
