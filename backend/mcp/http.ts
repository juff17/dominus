import { type IncomingMessage, type ServerResponse, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { errCode, logger } from '../core/log.ts'
import type { Api } from './client.ts'
import { INVALID_REQUEST, type Message, PARSE_ERROR, type Reply, isObj, respond } from './server.ts'
import { Interrupted, type ToolContext } from './tool-kit.ts'

const log = logger('mcp')

const MCP_HOST = '127.0.0.1'
const MCP_PATH = '/mcp'
export const MAX_BODY = 2 << 20
const BEAT_MS = 15_000
const RETRY_MS = 2000
const KEEP_ALIVE_MS = 75_000
const RECEIVE_MS = 30_000
const REFUSED = -32_000
const LOCAL_NAMES = new Set(['127.0.0.1', 'localhost'])

export type HttpMcpOptions = {
  port: number
  callerOf: (authorization: string | undefined) => number | null
  apiFor: (caller: number) => Api
  touch?: () => void
  beatMs?: number
  retryMs?: number
}
export type HttpMcp = { start: () => void; port: () => number | null; drain: (mostMs: number) => Promise<void>; close: () => void }

class TooLarge extends Error {}

function bodyOf(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY) reject(new TooLarge())
      else parts.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')))
    req.on('error', reject)
    req.on('close', () => reject(new Error('the client hung up')))
  })
}

function isLocalName(host: string | undefined): boolean {
  return LOCAL_NAMES.has((host ?? '').replace(/:\d+$/, '').toLowerCase())
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.destroyed) return
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), ...headers })
  res.end(text)
}

const refusal = (message: string, code = REFUSED): Reply => ({ jsonrpc: '2.0', id: null, error: { code, message } })

function progressTokenOf(m: Message): string | number | null {
  const meta = isObj(m.params) && isObj(m.params._meta) ? m.params._meta : {}
  return typeof meta.progressToken === 'string' || typeof meta.progressToken === 'number' ? meta.progressToken : null
}

export function httpMcp({ port, callerOf, apiFor, touch = () => {}, beatMs = BEAT_MS, retryMs = RETRY_MS }: HttpMcpOptions): HttpMcp {
  const draining = new AbortController()
  let running = 0
  let onIdle: (() => void)[] = []
  let isClosed = false
  let retry: NodeJS.Timeout | undefined

  const contextOf = (caller: number, gone?: AbortSignal): ToolContext => {
    const stop = gone ? AbortSignal.any([gone, draining.signal]) : draining.signal
    return {
      api: apiFor(caller),
      caller,
      now: Date.now,
      sleep: async ms => {
        try {
          await sleep(ms, undefined, { signal: stop })
        } catch {
          throw new Interrupted(draining.signal.aborted ? 'Dominus is restarting, so this stopped early. Nothing was lost: make the same call again.' : 'The client hung up')
        }
      },
    }
  }

  async function streamCall(m: Message, caller: number, res: ServerResponse): Promise<void> {
    const gone = new AbortController()
    res.once('close', () => gone.abort())
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
    res.write(': dominus\n\n')
    const event = (body: unknown) => `event: message\ndata: ${JSON.stringify(body)}\n\n`
    const progressToken = progressTokenOf(m)
    let progress = 0
    const beat = setInterval(() => {
      if (res.destroyed) return
      res.write(progressToken === null ? ': beat\n\n' : event({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress: ++progress } }))
    }, beatMs)
    try {
      const reply = await respond(m, contextOf(caller, gone.signal))
      if (!res.destroyed) res.end(reply ? event(reply) : undefined)
    } finally {
      clearInterval(beat)
    }
  }

  async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '').split('?')[0]
    if (path !== MCP_PATH) return sendJson(res, 404, refusal('Only the MCP endpoint is served here'))
    if (req.headers.origin !== undefined || !isLocalName(req.headers.host)) {
      log.warn('request refused', { reason: 'not a local client', host: req.headers.host, origin: req.headers.origin })
      return sendJson(res, 403, refusal('Browsers and other hosts may not call this'))
    }
    const caller = callerOf(req.headers.authorization)
    if (caller === null) {
      log.debug('request refused', { reason: 'unknown token' })
      return sendJson(res, 403, refusal('This token is not one dominusd gave a running session'))
    }
    if (req.method !== 'POST') return sendJson(res, 405, refusal('Only POST is served here'), { allow: 'POST' })
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return sendJson(res, 415, refusal('Send application/json'))
    touch()
    let message: unknown
    try {
      message = JSON.parse(await bodyOf(req))
    } catch (err) {
      if (err instanceof TooLarge) return sendJson(res, 413, refusal(`At most ${MAX_BODY} bytes`), { connection: 'close' })
      return sendJson(res, 400, refusal('Not JSON', PARSE_ERROR))
    }
    if (!isObj(message)) return sendJson(res, 400, refusal('A message is one JSON object', INVALID_REQUEST))
    if (message.method === 'tools/call' && 'id' in message) return streamCall(message, caller, res)
    const reply = await respond(message, contextOf(caller))
    if (reply) return sendJson(res, 200, reply)
    res.writeHead(202)
    res.end()
  }

  const server = createServer({ requestTimeout: RECEIVE_MS, headersTimeout: RECEIVE_MS, keepAliveTimeout: KEEP_ALIVE_MS }, (req, res) => {
    running++
    serve(req, res)
      .catch((err: unknown) => {
        log.error('request failed', { method: req.method, err })
        if (res.headersSent) res.destroy()
        else sendJson(res, 500, refusal('Something went wrong'))
      })
      .finally(() => {
        touch()
        if (--running) return
        for (const done of onIdle) done()
        onIdle = []
      })
  })

  const listen = () => {
    if (!isClosed) server.listen(port, MCP_HOST)
  }
  const listening = (): number | null => (server.listening ? (server.address() as AddressInfo).port : null)
  let isTaken = false
  server.on('listening', () => {
    isTaken = false
    log.info('listening', { port: listening() })
  })
  server.on('error', err => {
    if (!isTaken) log.error('port not opened', { port, err, code: errCode(err) })
    isTaken = true
    clearTimeout(retry)
    retry = setTimeout(listen, retryMs)
    retry.unref()
  })

  return {
    start: listen,
    port: listening,
    drain: async mostMs => {
      draining.abort()
      if (!running) return
      const over = new AbortController()
      await Promise.race([new Promise<void>(resolve => onIdle.push(resolve)), sleep(mostMs, undefined, { signal: over.signal })])
      over.abort()
      if (running) log.warn('calls cut short', { n: running, ms: mostMs })
    },
    close: () => {
      isClosed = true
      clearTimeout(retry)
      server.close()
      server.closeAllConnections()
    },
  }
}
