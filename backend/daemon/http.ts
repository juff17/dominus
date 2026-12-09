// The small HTTP layer under dominusd's API: a router of METHOD + path
// patterns, JSON bodies in and out, problem details (RFC 9457) for every
// error, and server-sent events. Node's own http module, no framework: the
// API is local, one user, a few clients.

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Agent } from '../agents/classify.ts'
import type { RouteScope, Scope } from './auth.ts'
import { logger } from '../core/log.ts'

const log = logger('dominusd')

export type Params = Record<string, string>
export type Request = {
  method: string
  path: string
  query: URLSearchParams
  params: Params
  headers: IncomingMessage['headers']
  body: () => Promise<unknown>
  raw: () => Promise<Buffer>
  // What the caller's token holds (auth.ts).
  scopes: ReadonlySet<Scope>
  // The agent a caller-bound token's request is from (caller.ts), whose own
  // proposals and notes are all it sees; null for any other token, which
  // sees everything.
  caller: Agent | null
}
// What a handler gives back: JSON with a status, no body, or bytes of a type.
// `outcome` is a 202's action, for what keeps replies (idempotency.ts): it
// isn't sent.
export type Reply =
  | { status: number; json: unknown; headers?: Record<string, string>; outcome?: Promise<{ isOk: boolean }> }
  | { status: number; empty: true }
  | { status: number; bytes: Buffer; type: string }
export type Handler = (req: Request) => Promise<Reply> | Reply
// `path` is as route() was given it, `/v1/notes/{noteId}`.
export type Route = { method: string; path: string; pattern: RegExp; keys: string[]; scope: RouteScope; handler: Handler }

// The one error a handler throws to answer with a problem.
export class Problem extends Error {
  status: number
  type: string
  detail: string
  errors: { field: string; message: string }[]
  constructor(status: number, type: string, title: string, detail = '', errors: { field: string; message: string }[] = []) {
    super(title)
    this.status = status
    this.type = type
    this.detail = detail
    this.errors = errors
  }
}

export const notFound = (what: string): Problem => new Problem(404, 'not-found', what)
export const invalid = (field: string, message: string): Problem => new Problem(422, 'invalid', message, '', [{ field, message }])
export const conflict = (type: string, title: string): Problem => new Problem(409, type, title)

export const ok = (json: unknown, status = 200): Reply => ({ status, json })
export const none = (): Reply => ({ status: 204, empty: true })

// `/v1/agents/{agentId}/answer` → a pattern with agentId captured. `scope`
// is what a caller's token must hold to call it (auth.ts).
export function route(method: string, path: string, scope: RouteScope, handler: Handler): Route {
  const keys: string[] = []
  const source = path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_m, key: string) => {
    keys.push(key)
    return '([^/]+)'
  })
  return { method, path, pattern: new RegExp(`^${source}$`), keys, scope, handler }
}

// A path segment as it was meant; a broken escape (%zz) is the caller's
// mistake, not dominusd's.
function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw new Problem(400, 'bad-path', 'The path has a broken % escape')
  }
}

// The route a method and path ask for, its params decoded once: 404 for no
// such path, 405 for a path without that method.
export function matchRoute(table: readonly Route[], method: string, path: string): { route: Route; params: Params } {
  const hits = table.filter(r => r.pattern.test(path))
  const route = hits.find(h => h.method === method)
  if (!route) throw hits.length ? new Problem(405, 'method-not-allowed', `${method} is not allowed here`) : new Problem(404, 'not-found', 'No such route')
  const m = route.pattern.exec(path) ?? []
  return { route, params: Object.fromEntries(route.keys.map((k, i) => [k, decoded(m[i + 1] ?? '')])) }
}

export const MAX_JSON = 1 << 20
export const MAX_BYTES = 20 << 20

function readAll(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = []
    let size = 0
    let over = false
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      // Past the limit the rest is read and dropped, so the client hears
      // 413 rather than a reset; far past it, the connection goes.
      if (size > limit) {
        if (!over) {
          over = true
          parts.length = 0
          reject(new Problem(413, 'too-large', 'Too large', `At most ${limit} bytes`))
        }
        if (size > limit * 4) req.destroy()
        return
      }
      parts.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(parts)))
    req.on('error', reject)
  })
}

export function requestOf(req: IncomingMessage, params: Params, url: URL, scopes: ReadonlySet<Scope>, caller: Agent | null = null): Request {
  let raw: Promise<Buffer> | null = null
  const bytes = (limit: number) => (raw ??= readAll(req, limit))
  return {
    method: req.method ?? 'GET',
    path: url.pathname,
    query: url.searchParams,
    params,
    headers: req.headers,
    scopes,
    caller,
    raw: () => bytes(MAX_BYTES),
    body: async () => {
      const b = await bytes(MAX_JSON)
      // Read before as raw bytes (an Idempotency-Key's check), under the
      // larger limit.
      if (b.length > MAX_JSON) throw new Problem(413, 'too-large', 'Too large', `At most ${MAX_JSON} bytes`)
      if (!b.length) return {}
      try {
        return JSON.parse(b.toString('utf8'))
      } catch {
        throw new Problem(400, 'bad-json', 'The body is not JSON')
      }
    },
  }
}

export function send(res: ServerResponse, reply: Reply): void {
  if ('empty' in reply) {
    res.writeHead(reply.status)
    res.end()
    return
  }
  if ('bytes' in reply) {
    res.writeHead(reply.status, { 'content-type': reply.type, 'content-length': reply.bytes.length })
    res.end(reply.bytes)
    return
  }
  const body = JSON.stringify(reply.json)
  const type = reply.status >= 400 ? 'application/problem+json' : 'application/json'
  res.writeHead(reply.status, { 'content-type': type, 'content-length': Buffer.byteLength(body), ...reply.headers })
  res.end(body)
}

export const problemReply = (p: Problem): Reply => ({
  status: p.status,
  json: { type: p.type, title: p.message, status: p.status, ...(p.detail ? { detail: p.detail } : {}), ...(p.errors.length ? { errors: p.errors } : {}) },
})

// ------------------------------------------------------------ body fields

type Obj = Record<string, unknown>
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

export function objectBody(v: unknown): Obj {
  if (!isObj(v)) throw new Problem(400, 'bad-body', 'The body must be a JSON object')
  return v
}

export function str(o: Obj, key: string, { required = false, empty = false } = {}): string | undefined {
  const v = o[key]
  if (v === undefined || v === null) {
    if (required) throw invalid(key, `${key} is required`)
    return undefined
  }
  if (typeof v !== 'string') throw invalid(key, `${key} must be a string`)
  if (!empty && required && !v.trim()) throw invalid(key, `${key} must not be empty`)
  return v
}

export function bool(o: Obj, key: string): boolean | undefined {
  const v = o[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'boolean') throw invalid(key, `${key} must be true or false`)
  return v
}

export function oneOf<T extends string>(o: Obj, key: string, values: readonly T[], required = false): T | undefined {
  const v = str(o, key, { required })
  if (v === undefined) return undefined
  if (!values.includes(v as T)) throw invalid(key, `${key} must be one of ${values.join(', ')}`)
  return v as T
}

export function strings(o: Obj, key: string): string[] | undefined {
  const v = o[key]
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || !v.every(x => typeof x === 'string')) throw invalid(key, `${key} must be a list of strings`)
  return v
}

// The files a Viewed mark is for: one as `path`, or several as `paths`.
// isList: they came as `paths`, so the reply names them that way.
export function pathsOf(o: Obj): { paths: string[]; isList: boolean } {
  const list = strings(o, 'paths')
  if (list === undefined) return { paths: [str(o, 'path', { required: true }) ?? ''], isList: false }
  if (o.path !== undefined && o.path !== null) throw invalid('paths', 'Give path or paths, not both')
  if (!list.length) throw invalid('paths', 'paths must not be empty')
  if (list.some(p => !p.trim())) throw invalid('paths', 'paths must not hold an empty path')
  return { paths: [...new Set(list)], isList: true }
}

// ------------------------------------------------------------ events

// One open text/event-stream. `send` writes an event; a client gone is
// dropped on its next write.
export type Stream = { send: (event: string, data: unknown) => void; close: () => void }
// What a stream may hold unsent before its client counts as gone.
const MAX_BUFFERED = 8 << 20

export function eventStream(res: ServerResponse, onClose: () => void): Stream {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
  res.write(': dominusd\n\n')
  const beat = setInterval(() => res.write(': beat\n\n'), 15_000)
  beat.unref()
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    clearInterval(beat)
    onClose()
  }
  res.on('close', close)
  return {
    send: (event, data) => {
      if (closed) return
      // A client that stopped reading (asleep, wedged) would have every
      // snapshot buffered here: it's dropped, and reconnects when it wakes.
      if (res.writableLength > MAX_BUFFERED) {
        log.warn('stream dropped', { err: 'client not reading', bytes: res.writableLength })
        res.destroy()
        close()
        return
      }
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    },
    close: () => {
      res.end()
      close()
    },
  }
}
