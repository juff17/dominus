import { connect } from 'node:net'
import { operationOf, resolve } from '../../e2e/openapi.mjs'
import { bent, mutated, value } from '../junk.mjs'
import { sample } from '../schema.mjs'

const TOKEN = 'Bearer fuzz-session'
const STATUSES = new Set([200, 202, 400, 403, 404, 405, 413, 415, 431, 417, 408])
const ANSWER_MS = 5000
const METHODS = ['initialize', 'ping', 'tools/list', 'tools/call', 'tools/call', 'tools/call', 'notifications/initialized', 'resources/list']

const okOf = o => Object.entries(o.op.responses).find(([status]) => status.startsWith('2'))

export async function open() {
  const { handle } = await import('../../../backend/mcp/server.ts')
  const { TOOLS } = await import('../../../backend/mcp/tools.ts')
  const { httpMcp } = await import('../../../backend/mcp/http.ts')
  const { BOUND_ROUTES } = await import('../../../backend/daemon/auth.ts')
  const notes = Object.fromEntries(TOOLS.map(t => [t.name, 0]))
  let shown = ''
  let strayed = ''
  /** @type {import('../rng.mjs').Rng} */
  let now

  const answerFor = (method, path) => {
    const url = new URL(path, 'http://dominusd')
    const o = operationOf(method, url.pathname)
    if (o && !BOUND_ROUTES.has(`${method} ${o.path}`)) strayed = `called ${method} ${path}, which this token may not`
    if (!o || now.chance(0.2)) return { status: now.pick([400, 401, 403, 404, 409, 422, 500]), type: 'application/problem+json', body: mutated(now, { type: 'invalid', title: 'No', detail: 'why', errors: [{ field: 'a', message: 'b' }] }, 0) }
    const [status, response] = okOf(o) ?? ['204', {}]
    const schema = resolve(response)?.content?.['application/json']?.schema
    return { status: Number(status), type: 'application/json', body: schema ? sample(now, schema) : undefined }
  }
  const api = { call: async (method, path) => answerFor(method, path) }
  const contextNow = () => {
    let clock = 1_800_000_000_000
    return { api, caller: 1, now: () => clock, sleep: async ms => void (clock += ms) }
  }

  const http = httpMcp({ port: 0, callerOf: header => (header === TOKEN ? 1 : null), apiFor: () => api })
  http.start()
  while (http.port() === null) await new Promise(done => setTimeout(done, 5))
  const port = Number(http.port())
  process.env.FUZZ_ONLY_PORT = String(port)

  const messageFor = r => {
    const tool = r.pick(TOOLS)
    const method = r.pick(METHODS)
    const args = r.chance(0.5) ? sample(r, tool.inputSchema) : mutated(r, sample(r, tool.inputSchema), 0.15)
    if (method === 'tools/call') notes[tool.name]++
    const params = method === 'tools/call' ? { name: tool.name, arguments: args, ...(r.chance(0.2) ? { _meta: { progressToken: value(r) } } : {}) } : method === 'initialize' ? { protocolVersion: r.pick(['2025-06-18', 'x', 1]) } : undefined
    const m = { jsonrpc: '2.0', id: r.pick([1, 'a', 0]), method, params }
    return r.chance(0.2) ? mutated(r, m) : m
  }

  function readJson(line) {
    try {
      return JSON.parse(line)
    } catch {
      return null
    }
  }

  function wrongReply(reply, asked) {
    if (reply === null) return ''
    if (reply.jsonrpc !== '2.0') return 'answered without jsonrpc 2.0'
    if (('result' in reply) === ('error' in reply)) return 'answered with both a result and an error, or neither'
    if (reply.error && (!Number.isInteger(reply.error.code) || typeof reply.error.message !== 'string')) return 'answered an error without a code and a message'
    const wantsId = asked && typeof asked === 'object' && (typeof asked.id === 'string' || typeof asked.id === 'number') ? asked.id : null
    if (reply.id !== wantsId) return 'answered another id'
    if (reply.result?.content?.some(c => c.type !== 'text' || typeof c.text !== 'string')) return 'answered a tool without text'
    return ''
  }

  function strangerTaken(reply, asked) {
    const tool = asked?.method === 'tools/call' && TOOLS.find(t => t.name === asked.params?.name)
    const args = asked?.params?.arguments
    if (!tool || !args || typeof args !== 'object') return ''
    const known = Object.keys(/** @type {any} */ (tool.inputSchema).properties)
    const odd = Object.keys(args).find(k => !known.includes(k))
    return odd !== undefined && reply?.result && !reply.result.isError ? `${tool.name} took ${JSON.stringify(odd)}, which is none of its arguments` : ''
  }

  async function overHttp(r, line) {
    const isKnown = r.chance(0.8)
    const isWhole = r.chance(0.6)
    const heads = { Host: `127.0.0.1:${port}`, Authorization: isKnown ? TOKEN : bent(r, TOKEN).replace(/[^\x20-\x7e]/g, ''), 'Content-Type': 'application/json', Connection: 'close' }
    const isForeign = r.chance(0.1)
    if (isForeign) Object.assign(heads, r.pick([{ Host: 'evil.example' }, { Origin: 'https://evil.example' }]))
    const body = Buffer.from(line)
    const method = isWhole ? 'POST' : r.pick(['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'])
    const path = isWhole ? '/mcp' : r.pick(['/mcp?x=1', '//mcp', '/mcp/', '/MCP', '/', `/${encodeURIComponent('\ud800'.toWellFormed())}`])
    const request = `${method} ${path} HTTP/1.1\r\n${Object.entries(heads).map(([k, v]) => `${k}: ${v}\r\n`).join('')}Content-Length: ${body.length}\r\n\r\n`
    shown = `${request}${line}`
    const raw = await new Promise((done, fail) => {
      let got = ''
      const socket = connect(port, '127.0.0.1')
      const late = setTimeout(() => {
        socket.destroy()
        fail(new Error(`no answer over HTTP in ${ANSWER_MS / 1000} s`))
      }, ANSWER_MS)
      const end = () => {
        clearTimeout(late)
        done(got)
      }
      socket.setEncoding('utf8').on('data', part => {
        got += part
      })
      socket.once('error', end).once('close', end)
      socket.end(Buffer.concat([Buffer.from(request), body]))
    })
    const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(raw)?.[1])
    if (!STATUSES.has(status)) return `answered ${status || 'nothing'} over HTTP`
    if ((heads.Authorization.trim() !== TOKEN || isForeign) && status < 300) return `answered ${status} to a caller it doesn't know`
    return ''
  }

  return {
    shown: () => shown,
    notes: () => notes,
    close: () => http.close(),
    async run(r) {
      now = r
      strayed = ''
      const asked = r.chance(0.05) ? value(r) : messageFor(r)
      const whole = JSON.stringify(asked) ?? 'null'
      const line = r.chance(0.05) ? bent(r, whole) : whole
      shown = line
      if (r.chance(0.2)) return (await overHttp(r, line)) || strayed
      const reply = await handle(line, contextNow())
      const sent = readJson(line)
      return wrongReply(reply, sent) || strangerTaken(reply, sent) || strayed
    },
  }
}
