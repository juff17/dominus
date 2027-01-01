import assert from 'node:assert/strict'
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { type IncomingMessage, type Server, createServer } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { after, before, test } from 'node:test'
import { pullUrl } from '../../tests/fixtures/names.ts'

type Box = { root: string; runtime: string; env: Record<string, string>; cleanup(): void }
const { listening, sandbox, socketsBlocked }: { listening(server: Server, path: string): Promise<void>; sandbox(name: string): Box; socketsBlocked(): Promise<string | false> } = await import(
  new URL('../../tests/harness.mjs', import.meta.url).href
)
const blocked = await socketsBlocked()

type Seen = { method: string; url: string; auth: string; caller: string; body: string }

const box = sandbox('mcp-framing')
const sock = join(box.runtime, 'fake-dominusd.sock')
const tokenFile = join(box.runtime, 'mcp.token')
const seen: Seen[] = []
let server: Server

const read = (req: IncomingMessage): Promise<string> =>
  new Promise(resolve => {
    let b = ''
    req.on('data', d => (b += d))
    req.on('end', () => resolve(b))
  })

before(async () => {
  if (blocked) return
  writeFileSync(tokenFile, 'mcp-secret\n', { mode: 0o600 })
  server = createServer(async (req, res) => {
    const body = await read(req)
    seen.push({ method: req.method ?? '', url: req.url ?? '', auth: String(req.headers.authorization ?? ''), caller: String(req.headers['dominus-caller'] ?? ''), body })
    const json = (status: number, v: unknown) => {
      res.writeHead(status, { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json' })
      res.end(JSON.stringify(v))
    }
    if (req.url === '/v1/health') return json(200, { version: '1' })
    if (req.method === 'GET' && req.url === '/v1/monitors') return json(200, { monitors: [{ id: 'm-1', title: 'babysit-77' }] })
    if (req.method === 'POST' && req.url === '/v1/proposals') return json(201, { id: '1-reply-a', kind: 'reply', status: 'pending', policy: 'ask', title: 'Reply to @amy' })
    json(404, { type: 'not-found', title: 'No such route', status: 404 })
  })
  await listening(server, sock)
})
after(async () => {
  if (server?.listening) await new Promise(r => server.close(r))
  box.cleanup()
})

function start(socket: string) {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [join(import.meta.dirname, 'server.ts')], {
    env: { ...box.env, DOMINUS_API_SOCKET: socket, DOMINUS_MCP_TOKEN_FILE: tokenFile, AGENT_HUB_LOG_DIR: join(box.root, 'logs') },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const replies = new Map<unknown, (v: Record<string, unknown>) => void>()
  const early: Record<string, unknown>[] = []
  createInterface({ input: child.stdout }).on('line', line => {
    const m = JSON.parse(line) as Record<string, unknown>
    const take = replies.get(m.id)
    if (take) take(m)
    else early.push(m)
  })
  const ask = (line: string, id: unknown): Promise<Record<string, unknown>> =>
    new Promise(resolve => {
      const got = early.find(m => m.id === id)
      if (got) return resolve(got)
      replies.set(id, resolve)
      child.stdin.write(`${line}\n`)
    })
  const rpc = (id: number, method: string, params?: unknown) => ask(JSON.stringify({ jsonrpc: '2.0', id, method, params }), id)
  return { child, ask, rpc }
}

test('initialize, tools/list and a call, with its token and its caller sent; a bad line is answered and the server goes on', { skip: blocked }, async () => {
  const { child, ask, rpc } = start(sock)
  try {
    const init = (await rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })).result as { serverInfo: { name: string } }
    assert.equal(init.serverInfo.name, 'dominus')
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    const tools = (await rpc(2, 'tools/list')).result as { tools: unknown[] }
    assert.equal(tools.tools.length, 41)
    const bad = await ask('{not json', null)
    assert.equal((bad.error as { code: number }).code, -32700)
    const monitors = (await rpc(3, 'tools/call', { name: 'list_monitors', arguments: {} })).result as { content: { text: string }[]; isError: boolean }
    assert.equal(monitors.isError, false)
    assert.match(monitors.content[0].text, /babysit-77/)
    const proposed = (await rpc(4, 'tools/call', { name: 'propose_reply', arguments: { prUrl: pullUrl(77), threadId: 'rc:1', body: 'Done.' } })).result as { isError: boolean }
    assert.equal(proposed.isError, false)
    const calls = seen.filter(s => s.url !== '/v1/health')
    assert.deepEqual(
      calls.map(s => [s.method, s.url]),
      [
        ['GET', '/v1/monitors'],
        ['POST', '/v1/proposals'],
      ],
    )
    for (const s of calls) assert.deepEqual([s.auth, s.caller], ['Bearer mcp-secret', String(process.pid)])
    assert.deepEqual(JSON.parse(calls[1].body), { kind: 'reply', prUrl: pullUrl(77), threadId: 'rc:1', body: 'Done.' })
    assert.equal((await rpc(5, 'ping')).result && true, true)
  } finally {
    child.kill()
  }
})

test('dominusd down: a tool error saying so, and the server keeps answering', { skip: blocked }, async () => {
  const gone = join(box.runtime, 'nobody.sock')
  writeFileSync(`${gone}.failed`, JSON.stringify({ n: 1, at: Date.now() }))
  const { child, rpc } = start(gone)
  try {
    const r = (await rpc(1, 'tools/call', { name: 'list_monitors', arguments: {} })).result as { content: { text: string }[]; isError: boolean }
    assert.equal(r.isError, true)
    assert.match(r.content[0].text, /dominusd is not running/)
    assert.ok((await rpc(2, 'ping')).result)
    assert.equal(child.exitCode, null)
  } finally {
    child.kill()
  }
})
