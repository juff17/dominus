import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

import { BIN, socketsBlocked } from '../harness.mjs'
import { asAgentOf } from './ask.mjs'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

const blocked = await socketsBlocked()
let w
let d
let port

before(async () => {
  if (blocked) return
  w = await world()
  const stat = readFileSync(`/proc/${process.pid}/stat`, 'utf8')
  const procStart = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
  w.box.write(join(w.box.claude, 'sessions', 's-http.json'), { sessionId: 's-http', pid: process.pid, cwd: join(w.root, 'projects', 'api'), kind: 'bg', jobId: 'job-http', status: 'busy', startedAt: Date.now(), procStart })
  d = await w.dominusd()
  port = (await d.get('/v1/health')).body.mcpPort
})
after(() => w?.close())

function sessionHeaders() {
  return new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', `"${join(BIN, 'dominus-mcp-headers')}"`], { env: w.env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    let err = ''
    child.stdout.on('data', c => (out += c))
    child.stderr.on('data', c => (err += c))
    child.on('close', code => (code ? reject(new Error(`exit ${code}: ${err}`)) : resolve(JSON.parse(out))))
  })
}

function ask(method, params, headers, onAnswer = () => {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, res => {
      onAnswer()
      let text = ''
      res.on('data', c => (text += c))
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? text) }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))
  })
}
const tool = async (headers, name, args = {}) => (await ask('tools/call', { name, arguments: args }, headers)).body.result

const serverAuth = () => ({ authorization: `Bearer ${readFileSync(join(w.box.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()}` })
const open = (caller, headers = {}) => d.call('POST', '/v1/mcp/sessions', {}, { ...serverAuth(), ...(caller ? { 'dominus-caller': String(caller) } : {}), ...headers })

test("a session's header script gives it a token that acts as that session and no other", { skip: blocked }, async () => {
  const mine = await sessionHeaders()
  const other = await open(w.monPid)
  assert.deepEqual([other.status, other.body.port], [201, port])
  const theirs = { authorization: `Bearer ${other.body.token}` }
  assert.equal((await tool(mine, 'add_note', { title: 'From HTTP', message: 'hi' })).isError, false)
  const listed = async headers => JSON.parse((await tool(headers, 'list_my_notes')).content[0].text).notes.map(n => n.title)
  assert.ok((await listed(mine)).includes('From HTTP'))
  assert.ok(!(await listed(theirs)).includes('From HTTP'))
  const all = (await d.get('/v1/snapshot')).body.notes
  assert.equal(all.find(n => n.title === 'From HTTP').agentId, 's-http')
})

test("the MCP server's own token opens nothing over HTTP, and a session's opens nothing on the API", { skip: blocked }, async () => {
  assert.equal((await ask('tools/list', {}, { ...serverAuth(), 'dominus-caller': String(w.monPid) })).status, 403, 'mcp.token can act as any session, so it must never work on, or be sent to, the TCP port')
  const { body } = await open(w.monPid)
  assert.equal((await d.call('GET', '/v1/agents', undefined, { authorization: `Bearer ${body.token}`, 'dominus-caller': String(w.monPid) })).status, 401)
})

test('a token is given only for a running process, to a caller that names one', { skip: blocked }, async () => {
  for (const caller of [undefined, 'x', 4194999]) {
    const r = await open(caller)
    assert.deepEqual([r.status, r.body.type], [403, 'unknown-caller'], String(caller))
  }
})

test('the same idempotency key gives each process its own token', { skip: blocked }, async () => {
  const key = { 'idempotency-key': 'same' }
  assert.notEqual((await open(w.monPid, key)).body.token, (await open(process.pid, key)).body.token)
})

test('a wait for a proposal its watcher already cleared says how it went, but only to its own session', { skip: blocked }, async () => {
  const mine = await sessionHeaders()
  const { id } = JSON.parse((await tool(mine, 'propose_jira', { ticket: 'ENG-8', body: 'Tested.' })).content[0].text)
  assert.equal((await d.call('POST', `/v1/proposals/${id}/reject`, {})).status, 200)
  const { session } = await w.saved(`approvals/${id}.json`)
  const [{ seen }] = (await d.call('GET', `/v1/watched/outcomes?pr=jira:ENG-8&session=${session}`)).body.outcomes
  assert.equal((await d.call('POST', '/v1/watched/outcomes/told', { id, seen })).body.isTold, true)
  const told = await tool(mine, 'wait_for_proposal', { id })
  assert.equal(told.isError, false, told.content[0].text)
  assert.equal(JSON.parse(told.content[0].text).status, 'rejected')
  const theirs = { authorization: `Bearer ${(await open(w.monPid)).body.token}` }
  assert.match((await tool(theirs, 'wait_for_proposal', { id })).content[0].text, /is gone/)
  const past = await d.call('GET', '/v1/approval-history', undefined, asAgentOf(w))
  assert.deepEqual(check('GET', '/v1/approval-history', past), [])
  assert.deepEqual([past.body.total, [...new Set(past.body.approvals.map(a => a.agentId))]], [past.body.approvals.length, ['s-mon']])
})

test('stopping dominusd ends a wait with a word to try again, and its next start refuses the old token', { skip: blocked }, async () => {
  const mine = await sessionHeaders()
  const made = JSON.parse((await tool(mine, 'propose_jira', { ticket: 'ENG-9', body: 'Tested.' })).content[0].text)
  const underWay = Promise.withResolvers()
  const waiting = ask('tools/call', { name: 'wait_for_proposal', arguments: { id: made.id } }, mine, () => underWay.resolve(undefined))
  await underWay.promise
  const closed = new Promise(r => d.child.once('exit', r))
  d.child.kill('SIGTERM')
  assert.match((await waiting).body.result.content[0].text, /restarting.*make the same call again/)
  await closed
  d = await w.dominusd()
  port = (await d.get('/v1/health')).body.mcpPort
  assert.equal((await ask('tools/list', {}, mine)).status, 403)
  assert.match((await tool(await sessionHeaders(), 'list_my_proposals')).content[0].text, new RegExp(made.id))
})

test('while another program holds the MCP port, a session is told so and given no token', { skip: blocked }, async () => {
  const holder = createServer()
  await new Promise(r => holder.listen(0, '127.0.0.1', () => r(undefined)))
  const address = holder.address()
  const other = await world()
  try {
    other.env.DOMINUS_MCP_PORT = String(typeof address === 'object' && address?.port)
    const held = await other.dominusd()
    const r = await held.call('POST', '/v1/mcp/sessions', {}, asAgentOf(other))
    assert.deepEqual(check('POST', '/v1/mcp/sessions', r), [])
    assert.deepEqual([r.status, r.body.type, 'token' in r.body], [503, 'mcp-port', false])
  } finally {
    await other.close()
    holder.close()
  }
})
