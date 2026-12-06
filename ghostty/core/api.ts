// For every client of dominusd's API (the tray, the hub, the popups and the
// desktop app's main process): start it when nothing answers on its socket,
// call it, and follow its events. The desktop app, bundled, names the
// dominusd to start itself (desktop/src/main/api.ts).

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { file } from './contract.ts'
import { errCode, errorMessage, logger } from './log.ts'
import { bin } from './paths.ts'
import { authHeader } from './token.ts'

const log = logger('client')

// `type` is the reply's content type. The body is parsed JSON, the bytes of an
// image, or else the text.
export type ApiReply = { status: number; body: unknown; type?: string }
// `raw` sends bytes of a type of their own (a picture) in place of a JSON body.
// `key` is an Idempotency-Key: sent again with the same body, the call gets
// the first one's reply rather than doing it twice (daemon/idempotency.ts).
// `headers` go in place of your token's Authorization: the MCP server sends
// its own token and its caller (ghostty/mcp/client.ts).
export type CallOptions = { raw?: { bytes: Uint8Array; type: string }; timeoutMs?: number; key?: string; headers?: () => Record<string, string> }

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

export function call(method: string, path: string, body?: unknown, socketPath = file('api'), { raw, timeoutMs = waits(path) ? WAIT_MS : CALL_MS, key, headers = authHeader }: CallOptions = {}): Promise<ApiReply> {
  return new Promise((resolve, reject) => {
    const data = raw ? Buffer.from(raw.bytes) : body === undefined ? null : Buffer.from(JSON.stringify(body))
    const sent = raw ? raw.type : 'application/json'
    const req = request(
      { socketPath, path, method, timeout: timeoutMs, headers: { ...headers(), ...(key ? { 'idempotency-key': key } : {}), ...(data ? { 'content-type': sent, 'content-length': data.length } : {}) } },
      res => {
        const parts: Buffer[] = []
        res.on('data', (d: Buffer) => parts.push(d))
        // Node drops a reply cut off part way with no end and no error: the
        // call would wait for good.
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
// answer, clients only ask for a while, longer after each one that failed in
// a row (10 s, 20 s, 40 s, then each minute): every poll of every open screen
// would start another and wait for it. The tray is a new process each poll,
// so the record is a file beside the socket, which every client shares, not
// memory.
export const RETRY_START_MS = 10_000
const MAX_RETRY_MS = 60_000
type Failed = { n: number; at: number }
export const failedFile = (socketPath: string): string => `${socketPath}.failed`
export const retryAfter = (n: number): number => Math.min(RETRY_START_MS * 2 ** Math.max(0, n - 1), MAX_RETRY_MS)

function lastFailed(socketPath: string): Failed | null {
  try {
    const v: unknown = JSON.parse(readFileSync(failedFile(socketPath), 'utf8'))
    if (typeof v === 'object' && v && 'n' in v && 'at' in v && typeof v.n === 'number' && typeof v.at === 'number') return { n: v.n, at: v.at }
    log.warn('start record unreadable', { path: failedFile(socketPath), err: 'not a record' })
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('start record unreadable', { path: failedFile(socketPath), err })
  }
  return null
}

// `since` is when this try began: a failure another client recorded since
// is the same outage (the hub, the tray and the desktop all try at once), so
// it's counted once.
function noteFailed(socketPath: string, since: number): void {
  const was = lastFailed(socketPath)
  if (was && was.at >= since && was.at <= Date.now()) return
  const n = (was?.n ?? 0) + 1
  try {
    writeFileSync(failedFile(socketPath), JSON.stringify({ n, at: Date.now() }))
  } catch (err) {
    log.warn('start record not written', { path: failedFile(socketPath), err })
  }
}

function clearFailed(socketPath: string): void {
  try {
    unlinkSync(failedFile(socketPath))
    log.info('dominusd answering again', { path: socketPath })
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('start record not removed', { path: failedFile(socketPath), err })
  }
}

// One from the future (the clock stepped back) is stale.
const tooSoon = (socketPath: string): boolean => {
  const f = lastFailed(socketPath)
  const now = Date.now()
  return !!f && f.at <= now && now - f.at < retryAfter(f.n)
}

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
  if (await answers(socketPath)) {
    if (existsSync(failedFile(socketPath))) clearFailed(socketPath)
    return true
  }
  if (tooSoon(socketPath)) return false
  const since = Date.now()
  if (!existsSync(dominusd)) {
    noteFailed(socketPath, since)
    log.error('dominusd missing', { path: dominusd })
    return false
  }
  log.info('dominusd starting', { path: dominusd })
  const child = spawn(dominusd, [], { detached: true, stdio: 'ignore' })
  child.on('error', err => log.error('dominusd not started', { err }))
  child.unref()
  const end = Date.now() + waitMs
  while (Date.now() < end) {
    if (await answers(socketPath)) {
      if (existsSync(failedFile(socketPath))) clearFailed(socketPath)
      return true
    }
    await sleep(100)
  }
  noteFailed(socketPath, since)
  log.error('dominusd not answering', { path: socketPath, ms: waitMs })
  return false
}

export type ApiEvent = { type: string; data: unknown }
const SILENT_MS = 60_000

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
        // Stopped while dominusd was starting: no stream opens after it.
        if (stopped) return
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
            // dominusd beats every 15 s: silence past this is a dominusd
            // that's wedged, which keeps the stream open but sends nothing.
            let silent = setTimeout(() => req.destroy(new Error('no word from dominusd')), SILENT_MS)
            res.on('close', () => clearTimeout(silent))
            res.setEncoding('utf8')
            res.on('data', (chunk: string) => {
              clearTimeout(silent)
              silent = setTimeout(() => req.destroy(new Error('no word from dominusd')), SILENT_MS)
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
                let parsed: unknown
                try {
                  parsed = JSON.parse(data)
                } catch (e) {
                  log.warn('event not json', { type, err: errorMessage(e) })
                  continue
                }
                // A throw in the client's handler is its own bug, logged as
                // that with its stack, not as dominusd sending bad JSON; the
                // stream goes on.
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
