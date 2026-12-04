// For a client of dominusd's API (the tray, the hub and the popups): start
// it when nothing answers on its socket, call it, and follow its events. The
// desktop app has its own copy in desktop/src/main/api.ts: bundled, it can't
// find bin/dominusd through paths.ts, and it uploads and reads bytes.

import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { file } from './contract.ts'
import { errorMessage, logger } from './log.ts'
import { bin } from './paths.ts'
import { authHeader } from './token.ts'

const log = logger('client')

export type ApiReply = { status: number; body: unknown }

// When each socket last answered. A client asks before every call whether
// dominusd is up (ensureApi); one that answered moments ago is taken as up,
// so a popup polling twice a second doesn't double its requests with health
// checks. A call that can't connect forgets it at once.
const FRESH_MS = 3000
const heard = new Map<string, number>()
const cantConnect = (err: unknown): boolean => ['ENOENT', 'ECONNREFUSED'].includes((err as NodeJS.ErrnoException)?.code ?? '')

export function call(method: string, path: string, body?: unknown, socketPath = file('api')): Promise<ApiReply> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body))
    const req = request(
      { socketPath, path, method, timeout: 30_000, headers: { ...authHeader(), ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) } },
      res => {
        const parts: Buffer[] = []
        res.on('data', (d: Buffer) => parts.push(d))
        res.on('end', () => {
          heard.set(socketPath, Date.now())
          const text = Buffer.concat(parts).toString('utf8')
          let parsed: unknown = text
          if ((res.headers['content-type'] ?? '').includes('json') && text) {
            try {
              parsed = JSON.parse(text)
            } catch (err) {
              // The text as it came: the caller reads a problem from it as from any other body.
              log.warn('reply not json', { cmd: [method, path], status: res.statusCode, err })
            }
          }
          resolve({ status: res.statusCode ?? 0, body: parsed })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('dominusd gave no answer in 30 s')))
    req.on('error', err => {
      if (cantConnect(err)) heard.delete(socketPath)
      reject(err)
    })
    if (data) req.write(data)
    req.end()
  })
}

const answers = async (socketPath: string): Promise<boolean> => {
  try {
    return (await call('GET', '/v1/health', undefined, socketPath)).status === 200
  } catch {
    return false
  }
}

// Starts bin/dominusd when nothing answers, and waits up to `waitMs` for it.
// After a start that didn't answer, clients only ask for a while: every
// poll of every open screen would start another and wait for it.
const RETRY_START_MS = 10_000
const failedAt = new Map<string, number>()

export async function ensureApi(socketPath = file('api'), waitMs = 5000): Promise<boolean> {
  if (Date.now() - (heard.get(socketPath) ?? 0) < FRESH_MS) return true
  if (await answers(socketPath)) return true
  if (Date.now() - (failedAt.get(socketPath) ?? -RETRY_START_MS) < RETRY_START_MS) return false
  log.info('dominusd starting', {})
  const child = spawn(bin('dominusd'), [], { detached: true, stdio: 'ignore' })
  child.on('error', err => log.error('dominusd not started', { err }))
  child.unref()
  const end = Date.now() + waitMs
  while (Date.now() < end) {
    if (await answers(socketPath)) return true
    await sleep(100)
  }
  failedAt.set(socketPath, Date.now())
  log.error('dominusd not answering', { path: socketPath, ms: waitMs })
  return false
}

export type ApiEvent = { type: string; data: unknown }

// Follows /v1/events until stopped. `connection` events say when the stream
// is up ({ isUp: true }) and when it dropped ({ isUp: false, err }): then it
// starts dominusd if it went away, and connects again, waiting longer each
// time up to 10 s.
export function events(onEvent: (e: ApiEvent) => void, socketPath = file('api'), ensure: (socketPath: string) => Promise<boolean> = ensureApi): () => void {
  let stopped = false
  let current: ReturnType<typeof request> | null = null
  void (async () => {
    let wait = 500
    while (!stopped) {
      let err = ''
      if (await ensure(socketPath)) {
        err = await new Promise<string>(done => {
          const req = request({ socketPath, path: '/v1/events', method: 'GET', headers: { ...authHeader(), accept: 'text/event-stream' } }, res => {
            onEvent({ type: 'connection', data: { isUp: true } })
            log.debug('events connected', { path: socketPath })
            wait = 500
            let buf = ''
            res.setEncoding('utf8')
            res.on('data', (chunk: string) => {
              buf += chunk
              for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
                const block = buf.slice(0, i)
                buf = buf.slice(i + 2)
                let type = 'message'
                let data = ''
                for (const line of block.split('\n')) {
                  if (line.startsWith('event: ')) type = line.slice(7)
                  else if (line.startsWith('data: ')) data += line.slice(6)
                }
                if (!data) continue
                try {
                  onEvent({ type, data: JSON.parse(data) })
                } catch (e) {
                  log.warn('event not json', { type, err: errorMessage(e) })
                }
              }
            })
            res.on('end', () => done('the stream ended'))
            res.on('error', e => done(errorMessage(e)))
          })
          current = req
          req.on('error', e => done(errorMessage(e)))
          req.end()
        })
      } else err = "it didn't start"
      if (stopped) return
      log.warn('events dropped', { path: socketPath, err, ms: wait })
      onEvent({ type: 'connection', data: { isUp: false, err } })
      await sleep(wait)
      wait = Math.min(wait * 2, 10_000)
    }
  })()
  return () => {
    stopped = true
    current?.destroy()
  }
}
