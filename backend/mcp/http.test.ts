import assert from 'node:assert/strict'
import { type IncomingHttpHeaders, createServer, request } from 'node:http'
import { type AddressInfo, Server } from 'node:net'
import { type TestContext, test } from 'node:test'
import type { ApiReply } from '../core/api.ts'
import { type HttpMcpOptions, MAX_BODY, httpMcp } from './http.ts'

type Got = { status: number; headers: IncomingHttpHeaders; text: string }
type Ask = { method?: string; path?: string; headers?: Record<string, string>; body?: string }

const AUTH = { authorization: 'Bearer good', 'content-type': 'application/json' }
const rpc = (method: string, params?: unknown, id: number | null = 1) => JSON.stringify({ jsonrpc: '2.0', ...(id === null ? {} : { id }), method, ...(params ? { params } : {}) })
const toolCall = (name: string, args: unknown = {}, meta?: unknown) => rpc('tools/call', { name, arguments: args, ...(meta ? { _meta: meta } : {}) })
const events = (text: string) => [...text.matchAll(/^event: message\ndata: (.+)$/gm)].map(m => JSON.parse(m[1]))
const PENDING = { status: 200, body: { id: '1-x', status: 'pending' } }

async function until(is: () => boolean): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (is()) return
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('never happened')
}

async function started(t: TestContext, { answer, ...o }: Partial<HttpMcpOptions> & { answer?: () => Promise<ApiReply> | ApiReply } = {}) {
  const calls: { caller: number; path: string }[] = []
  const mcp = httpMcp({
    port: 0,
    callerOf: a => (a === 'Bearer good' ? 77 : null),
    apiFor: caller => ({
      call: async (_method, path) => {
        calls.push({ caller, path })
        return answer ? answer() : { status: 200, body: { monitors: [] } }
      },
    }),
    ...o,
  })
  t.after(() => mcp.close())
  mcp.start()
  await until(() => mcp.port() !== null)
  const send = ({ method = 'POST', path = '/mcp', headers = AUTH, body }: Ask) => {
    const req = request({ host: '127.0.0.1', port: mcp.port() ?? 0, path, method, headers })
    const reply = new Promise<Got>((resolve, reject) => {
      req.on('error', reject)
      req.on('response', res => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', d => (text += d))
        res.on('error', reject)
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }))
      })
    })
    req.end(body)
    return { req, reply }
  }
  return { mcp, calls, send, ask: (o: Ask) => send(o).reply }
}

test('initialize and tools/list answer as JSON, a notification gets 202, and a call comes back as an event from its own caller', async t => {
  const s = await started(t)
  const init = await s.ask({ body: rpc('initialize', { protocolVersion: '2025-06-18' }) })
  assert.deepEqual([init.status, init.headers['content-type'], JSON.parse(init.text).result.serverInfo.name], [200, 'application/json', 'dominus'])
  assert.ok(JSON.parse((await s.ask({ body: rpc('tools/list') })).text).result.tools.length > 40)
  assert.equal((await s.ask({ body: rpc('notifications/initialized', undefined, null) })).status, 202)
  const called = await s.ask({ body: toolCall('list_monitors') })
  assert.deepEqual([called.status, called.headers['content-type']], [200, 'text/event-stream'], 'Answer a tool call as a stream: Claude Code gives up on a plain reply that takes about a minute')
  assert.equal(events(called.text)[0].result.isError, false)
  assert.deepEqual(s.calls, [{ caller: 77, path: '/v1/monitors' }])
})

test('a token it does not know is 403, never 401, because Claude Code only asks for a new one on 403', async t => {
  const s = await started(t)
  for (const headers of [{ ...AUTH, authorization: 'Bearer bad' }, { 'content-type': 'application/json' }]) {
    const r = await s.ask({ headers, body: toolCall('list_monitors') })
    assert.equal(r.status, 403)
    assert.equal(r.headers['www-authenticate'], undefined)
  }
  assert.deepEqual(s.calls, [])
})

test('a browser, another host name, another path, method or type, and a body too large or not JSON are refused', async t => {
  const s = await started(t)
  const body = toolCall('list_monitors')
  const statuses: number[] = []
  for (const ask of [
    { body, headers: { ...AUTH, origin: 'http://localhost:3000' } },
    { body, headers: { ...AUTH, host: 'evil.example:17377' } },
    { body, path: '/v1/agents' },
    { method: 'GET' },
    { body, headers: { ...AUTH, 'content-type': 'text/plain' } },
    { body: '{oops' },
    { body: '[]' },
  ])
    statuses.push((await s.ask(ask)).status)
  assert.deepEqual(statuses, [403, 403, 404, 405, 415, 400, 400])
  const large = await s.ask({ body: 'x'.repeat(MAX_BODY + 1) }).then(
    r => String(r.status),
    (err: NodeJS.ErrnoException) => err.code ?? '',
  )
  assert.ok(['413', 'ECONNRESET', 'EPIPE'].includes(large), large)
  assert.deepEqual(s.calls, [])
})

test('a long call sends progress while it waits, with the token the client gave', async t => {
  let isDone = false
  const s = await started(t, { beatMs: 20, answer: () => (isDone ? { status: 200, body: { id: '1-x', status: 'done' } } : PENDING) })
  const waiting = s.ask({ body: toolCall('wait_for_proposal', { id: '1-x' }, { progressToken: 'p1' }) })
  await until(() => s.calls.length > 0)
  isDone = true
  const got = events((await waiting).text)
  const beats = got.slice(0, -1)
  assert.ok(beats.length > 1)
  assert.deepEqual(
    beats.slice(0, 2).map(b => [b.method, b.params]),
    [
      ['notifications/progress', { progressToken: 'p1', progress: 1 }],
      ['notifications/progress', { progressToken: 'p1', progress: 2 }],
    ],
  )
  assert.match(got.at(-1).result.content[0].text, /"done"/)
})

test('a client that hangs up ends its wait, so nothing polls for it', async t => {
  let touches = 0
  const s = await started(t, { answer: () => PENDING, touch: () => touches++ })
  const { req, reply } = s.send({ body: toolCall('wait_for_proposal', { id: '1-x' }) })
  reply.catch(() => {})
  await until(() => s.calls.length > 0)
  assert.equal(touches, 1, 'the call is still under way')
  req.destroy()
  await until(() => touches === 2)
  assert.equal(s.calls.length, 1)
})

test('a drain tells a waiting call to try again, and lets one under way finish', async t => {
  let finish = (_r: ApiReply): void => {}
  let isFirst = true
  const s = await started(t, {
    answer: () => {
      if (!isFirst) return new Promise<ApiReply>(r => (finish = r))
      isFirst = false
      return PENDING
    },
  })
  const waiting = s.ask({ body: toolCall('wait_for_proposal', { id: '1-x' }) })
  await until(() => s.calls.length === 1)
  const working = s.ask({ body: toolCall('list_monitors') })
  await until(() => s.calls.length === 2)
  const drained = s.mcp.drain(5000)
  const told = events((await waiting).text)[0].result
  assert.equal(told.isError, false)
  assert.match(told.content[0].text, /restarting.*make the same call again/)
  finish({ status: 200, body: { monitors: ['kept'] } })
  await drained
  assert.match(events((await working).text)[0].result.content[0].text, /kept/)
})

test('a port another program holds is tried again until it is free', async t => {
  const other = createServer()
  await new Promise<void>(r => other.listen(0, '127.0.0.1', r))
  const { port } = other.address() as AddressInfo
  const mcp = httpMcp({ port, callerOf: () => 1, apiFor: () => ({ call: async () => ({ status: 200, body: {} }) }), retryMs: 20 })
  t.after(() => mcp.close())
  const tries = t.mock.method(Server.prototype, 'listen')
  mcp.start()
  await until(() => tries.mock.callCount() >= 3)
  assert.equal(mcp.port(), null)
  await new Promise(r => other.close(r))
  await until(() => mcp.port() === port)
})
