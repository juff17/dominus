// For every client of dominusd's API (the tray, the hub, the popups and the
// desktop app's main process): start it when nothing answers on its socket,
// call it, and follow its events. The desktop app, bundled, names the
// dominusd to start itself (desktop/src/main/api.ts).

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { request } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { file } from './contract.ts'
import { errorMessage, logger } from './log.ts'
import { bin } from './paths.ts'
import { authHeader } from './token.ts'

const log = logger('client')

// `type` is the reply's content type. The body is parsed JSON, the bytes of an
// image, or else the text.
export type ApiReply = { status: number; body: unknown; type?: string }
// `raw` sends bytes of a type of their own (a picture) in place of a JSON body.
export type CallOptions = { raw?: { bytes: Uint8Array; type: string }; timeoutMs?: number }

// When each socket last answered. A client asks before every call whether
// dominusd is up (ensureApi); one that answered moments ago is taken as up,
// so a popup polling twice a second doesn't double its requests with health
// checks. A call that can't connect forgets it at once.
const FRESH_MS = 3000
const heard = new Map<string, number>()
const cantConnect = (err: unknown): boolean => ['ENOENT', 'ECONNREFUSED'].includes((err as NodeJS.ErrnoException)?.code ?? '')

// A call that asks to wait for its action (?wait=true) hears nothing until
// the action ends: an approval runs up to 3 minutes, a ticket's start looks
// for its repo for 90 s. Cut off sooner, the client would say it failed
// while dominusd went on and did it.
export const WAIT_MS = 10 * 60_000
export const waits = (path: string): boolean => /[?&]wait=true(&|$)/.test(path)
export const CALL_MS = 30_000

export function call(method: string, path: string, body?: unknown, socketPath = file('api'), { raw, timeoutMs = waits(path) ? WAIT_MS : CALL_MS }: CallOptions = {}): Promise<ApiReply> {
  return new Promise((resolve, reject) => {
    const data = raw ? Buffer.from(raw.bytes) : body === undefined ? null : Buffer.from(JSON.stringify(body))
    const sent = raw ? raw.type : 'application/json'
    const req = request(
      { socketPath, path, method, timeout: timeoutMs, headers: { ...authHeader(), ...(data ? { 'content-type': sent, 'content-length': data.length } : {}) } },
      res => {
        const parts: Buffer[] = []
        res.on('data', (d: Buffer) => parts.push(d))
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
              // The text as it came: the caller reads a problem from it as from any other body.
              log.warn('reply not json', { cmd: [method, path], status: res.statusCode, err })
            }
          }
          resolve({ status: res.statusCode ?? 0, type, body: parsed })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error(`dominusd gave no answer in ${Math.round(timeoutMs / 1000)} s`)))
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

// Starts `dominusd` (bin/dominusd unless the caller names another) when
// nothing answers, and waits up to `waitMs` for it. After a start that didn't
// answer, clients only ask for a while: every poll of every open screen would
// start another and wait for it.
const RETRY_START_MS = 10_000
const failedAt = new Map<string, number>()

// One start at a time per socket: the hub's stream, its polls and a
// popup's all notice an outage at once, and each would start a dominusd and
// wait for it.
const starting = new Map<string, Promise<boolean>>()

export function ensureApi(socketPath = file('api'), waitMs = 5000, dominusd = bin('dominusd')): Promise<boolean> {
  if (Date.now() - (heard.get(socketPath) ?? 0) < FRESH_MS) return Promise.resolve(true)
  const under = starting.get(socketPath)
  if (under) return under
  const p = startApi(socketPath, waitMs, dominusd).finally(() => starting.delete(socketPath))
  starting.set(socketPath, p)
  return p
}

async function startApi(socketPath: string, waitMs: number, dominusd: string): Promise<boolean> {
  if (await answers(socketPath)) return true
  if (Date.now() - (failedAt.get(socketPath) ?? -RETRY_START_MS) < RETRY_START_MS) return false
  if (!existsSync(dominusd)) {
    failedAt.set(socketPath, Date.now())
    log.error('dominusd missing', { path: dominusd })
    return false
  }
  log.info('dominusd starting', { path: dominusd })
  const child = spawn(dominusd, [], { detached: true, stdio: 'ignore' })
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
            // A refusal (no token yet, a token from before a restart) or an
            // error is not a stream: up only once events can come, and the
            // problem's title is why it's down, with the wait growing.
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

// What a refused or failed reply says, as one line.
function problemOf(status: number, text: string): string {
  try {
    const b = JSON.parse(text) as { title?: unknown; detail?: unknown }
    const said = [b.title, b.detail].filter(x => typeof x === 'string' && x).join(': ')
    if (said) return `${status} ${said}`
  } catch {
    // Not a problem body: the status says it.
  }
  return `dominusd answered ${status}`
}
