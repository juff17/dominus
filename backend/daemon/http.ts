import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Agent } from '../agents/classify.ts'
import type { RouteScope, Scope } from './auth.ts'
import { type Image, imageList } from '../core/images.ts'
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
  scopes: ReadonlySet<Scope>
  caller: Agent | null
}
export type Reply =
  | { status: number; json: unknown; headers?: Record<string, string>; outcome?: Promise<{ isOk: boolean }> }
  | { status: number; empty: true }
  | { status: number; bytes: Buffer; type: string }
  | { status: 200; stream: (to: Stream) => () => void }
export type Handler = (req: Request) => Promise<Reply> | Reply
export type Route = { method: string; path: string; pattern: RegExp; keys: string[]; scope: RouteScope; handler: Handler }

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

export function route(method: string, path: string, scope: RouteScope, handler: Handler): Route {
  const keys: string[] = []
  const source = path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_m, key: string) => {
    keys.push(key)
    return '([^/]+)'
  })
  return { method, path, pattern: new RegExp(`^${source}$`), keys, scope, handler }
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    throw new Problem(400, 'bad-path', 'The path has a broken % escape')
  }
}

export function routeAt(table: readonly Route[], method: string, path: string): Route | Problem {
  const hits = table.filter(r => r.pattern.test(path))
  const route = hits.find(h => h.method === method)
  if (route) return route
  return hits.length ? new Problem(405, 'method-not-allowed', `${method} is not allowed here`) : new Problem(404, 'not-found', 'No such route')
}

export function paramsAt(route: Route, path: string): Params {
  const m = route.pattern.exec(path) ?? []
  return Object.fromEntries(route.keys.map((k, i) => [k, decoded(m[i + 1] ?? '')]))
}

const MAX_JSON = 1 << 20
const MAX_BYTES = 20 << 20

function readAll(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = []
    let size = 0
    let over = false
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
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
  flag(url.searchParams, 'wait')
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
  if ('stream' in reply) {
    let off = () => {}
    const to = eventStream(res, () => off())
    off = reply.stream(to)
    return
  }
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

export function atMost(o: Obj, key: string, most: number, required = false): string | undefined {
  const v = str(o, key, { required })
  if (v !== undefined && v.length > most) throw invalid(key, `${key} is at most ${most} characters, and this is ${v.length}: make it shorter`)
  return v?.trim()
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

export function num(o: Obj, key: string): number | undefined {
  const v = o[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number') throw invalid(key, `${key} must be a number`)
  return v
}

export function flag(q: URLSearchParams, key: string, or = false): boolean {
  const v = q.get(key)
  if (v === null) return or
  if (v !== 'true' && v !== 'false') throw invalid(key, `${key} must be true or false`)
  return v === 'true'
}

export function limitOf(q: URLSearchParams, or: number, most: number): number {
  const v = q.get('limit')
  if (v === null) return or
  const n = /^\d{1,9}$/.test(v) ? Number(v) : 0
  if (n < 1 || n > most) throw invalid('limit', `limit must be a whole number from 1 to ${most}`)
  return n
}

export function strings(o: Obj, key: string, most = Number.POSITIVE_INFINITY): string[] | undefined {
  const v = o[key]
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || !v.every(x => typeof x === 'string')) throw invalid(key, `${key} must be a list of strings`)
  if (v.length > most) throw invalid(key, `${key} holds ${most} at most`)
  return v
}

export function imagesOf(o: Obj): Image[] | undefined {
  const v = o.images
  if (v === undefined || v === null) return undefined
  const images = imageList(v)
  if (!Array.isArray(v) || images.length !== v.length) throw invalid('images', 'images is a list of objects with n, a number from 1, and path')
  return images
}

export function pathsOf(o: Obj): { paths: string[]; isList: boolean } {
  const list = strings(o, 'paths')
  if (list === undefined) return { paths: [str(o, 'path', { required: true }) ?? ''], isList: false }
  if (o.path !== undefined && o.path !== null) throw invalid('paths', 'Give path or paths, not both')
  if (!list.length) throw invalid('paths', 'paths must not be empty')
  if (list.some(p => !p.trim())) throw invalid('paths', 'paths must not hold an empty path')
  return { paths: [...new Set(list)], isList: true }
}

export type Stream = { send: (event: string, data: unknown) => void; close: () => void }
const MAX_BUFFERED = 8 << 20

export function eventStream(res: ServerResponse, onClose: () => void): Stream {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' })
  res.write(': dominusd\n\n')
  const beat = setInterval(() => res.write(': beat\n\n'), 15_000)
  beat.unref()
  let first = 0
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
      if (res.writableLength > MAX_BUFFERED + first) {
        log.warn('stream dropped', { err: 'client not reading', bytes: res.writableLength })
        res.destroy()
        close()
        return
      }
      const text = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
      first ||= Buffer.byteLength(text)
      res.write(text)
    },
    close: () => {
      res.end()
      close()
    },
  }
}
