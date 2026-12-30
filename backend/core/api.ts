import { request } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { file } from './contract.ts'
import { errorMessage, logger } from './log.ts'
import { authHeader } from './token.ts'

const log = logger('client')

export type ApiReply = { status: number; body: unknown; type?: string }
export type CallOptions = { raw?: { bytes: Uint8Array; type: string }; timeoutMs?: number; key?: string; headers?: () => Record<string, string> }

const FRESH_MS = 3000
const heard = new Map<string, number>()
export const heardLately = (socketPath: string): boolean => Date.now() - (heard.get(socketPath) ?? 0) < FRESH_MS
export const forgetHeard = (socketPath: string): void => void heard.delete(socketPath)
export const cantConnect = (err: unknown): boolean => ['ENOENT', 'ECONNREFUSED'].includes((err as NodeJS.ErrnoException)?.code ?? '')

export const WAIT_MS = 10 * 60_000
export const waits = (path: string): boolean => /[?&]wait=true(&|$)/.test(path)
const CALL_MS = 30_000

export function call(method: string, path: string, body?: unknown, socketPath = file('api'), { raw, timeoutMs = waits(path) ? WAIT_MS : CALL_MS, key, headers = authHeader }: CallOptions = {}): Promise<ApiReply> {
  return new Promise((resolve, reject) => {
    const data = raw ? Buffer.from(raw.bytes) : body === undefined ? null : Buffer.from(JSON.stringify(body))
    const sent = raw ? raw.type : 'application/json'
    const req = request(
      { socketPath, path, method, timeout: timeoutMs, headers: { ...headers(), ...(key ? { 'idempotency-key': key } : {}), ...(data ? { 'content-type': sent, 'content-length': data.length } : {}) } },
      res => {
        const parts: Buffer[] = []
        res.on('data', (d: Buffer) => parts.push(d))
        res.on('error', reject)
        res.on('close', () => {
          if (!res.complete) reject(new Error('dominusd closed the connection part way through its answer'))
        })
        res.on('end', () => {
          heard.set(socketPath, Date.now())
          const bytes = Buffer.concat(parts)
          const type = String(res.headers['content-type'] ?? '')
          const text = type.startsWith('image/') ? '' : bytes.toString('utf8')
          let parsed: unknown = type.startsWith('image/') ? new Uint8Array(bytes) : text
          if (type.includes('json') && text) {
            try {
              parsed = JSON.parse(text)
            } catch (err) {
              log.warn('reply not json', { cmd: [method, path], status: res.statusCode, err })
            }
          }
          resolve({ status: res.statusCode ?? 0, type, body: parsed })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error(`dominusd gave no answer in ${Math.round(timeoutMs / 1000)} s`)))
    req.on('error', err => {
      if (cantConnect(err)) forgetHeard(socketPath)
      reject(err)
    })
    if (data) req.write(data)
    req.end()
  })
}

export type ApiEvent = { type: string; data: unknown }
const SILENT_MS = 60_000
const STEADY_MS = 2000

export type EventsFrom = { path?: string; headers?: () => Record<string, string>; ensure: (socketPath: string) => Promise<boolean>; steadyMs?: number }
export function events(onEvent: (e: ApiEvent) => void, socketPath: string, { path = '/v1/events', headers = authHeader, ensure, steadyMs = STEADY_MS }: EventsFrom): () => void {
  let stopped = false
  let current: ReturnType<typeof request> | null = null
  void (async () => {
    let wait = 500
    while (!stopped) {
      let err = ''
      let status = 0
      let upAt = Number.POSITIVE_INFINITY
      if (await ensure(socketPath)) {
        if (stopped) return
        err = await new Promise<string>(done => {
          const req = request({ socketPath, path, method: 'GET', headers: { ...headers(), accept: 'text/event-stream' } }, res => {
            status = res.statusCode ?? 0
            if (res.statusCode !== 200 || !String(res.headers['content-type'] ?? '').startsWith('text/event-stream')) {
              let text = ''
              res.setEncoding('utf8')
              res.on('data', (chunk: string) => void (text += chunk))
              res.on('end', () => done(problemOf(res.statusCode ?? 0, text)))
              res.on('error', e => done(errorMessage(e)))
              return
            }
            onEvent({ type: 'connection', data: { isUp: true } })
            log.debug('events connected', { path: socketPath })
            wait = 500
            upAt = performance.now()
            let buf = ''
            let silent = setTimeout(() => req.destroy(new Error('no word from dominusd')), SILENT_MS)
            res.on('close', () => clearTimeout(silent))
            res.setEncoding('utf8')
            res.on('data', (chunk: string) => {
              clearTimeout(silent)
              silent = setTimeout(() => req.destroy(new Error('no word from dominusd')), SILENT_MS)
              const unread = Math.max(0, buf.length - 1)
              buf += chunk
              for (let i = buf.indexOf('\n\n', unread); i >= 0; i = buf.indexOf('\n\n')) {
                const block = buf.slice(0, i)
                buf = buf.slice(i + 2)
                let type = 'message'
                let data = ''
                for (const line of block.split('\n')) {
                  if (line.startsWith('event: ')) type = line.slice(7)
                  else if (line.startsWith('data: ')) data += line.slice(6)
                }
                if (!data) continue
                let parsed: unknown
                try {
                  parsed = JSON.parse(data)
                } catch (e) {
                  log.warn('event not json', { type, err: errorMessage(e) })
                  continue
                }
                try {
                  onEvent({ type, data: parsed })
                } catch (e) {
                  log.error('event handler failed', { type, err: errorMessage(e), stack: e instanceof Error ? e.stack : undefined })
                }
              }
            })
            res.on('end', () => done('the stream ended'))
            res.on('error', e => done(errorMessage(e)))
          })
          current = req
          req.on('error', e => {
            if (cantConnect(e)) forgetHeard(socketPath)
            done(errorMessage(e))
          })
          req.end()
        })
      } else err = 'it didn’t start'
      if (stopped) return
      const wasSteady = performance.now() - upAt >= steadyMs
      if (wasSteady) forgetHeard(socketPath)
      log.warn('events dropped', { path: socketPath, err, ms: wasSteady ? 0 : wait })
      onEvent({ type: 'connection', data: { isUp: false, err, status } })
      if (wasSteady) continue
      await sleep(wait)
      wait = Math.min(wait * 2, 10_000)
    }
  })()
  return () => {
    stopped = true
    current?.destroy()
  }
}

function problemOf(status: number, text: string): string {
  try {
    const b = JSON.parse(text) as { title?: unknown; detail?: unknown }
    const said = [b.title, b.detail].filter(x => typeof x === 'string' && x).join(': ')
    if (said) return said
  } catch (err) {
    log.warn('error reply not json', { status, err })
  }
  return `dominusd answered ${status}`
}
