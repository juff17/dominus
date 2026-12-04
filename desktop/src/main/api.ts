// dominusd's API, from the main process: calls over its Unix socket, its
// event stream, and starting it when nothing answers. ghostty/core/api.ts
// is the same for Node clients; this one is bundled into Electron.

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { file } from '../../../ghostty/core/contract.ts'
import { errorMessage, logger } from '../../../ghostty/core/log.ts'
import { authHeader } from '../../../ghostty/core/token.ts'

const log = logger('desktop')

export type Reply = { status: number; type: string; body: unknown }

export const socketPath = (): string => file('api')

export function call(method: string, path: string, body?: unknown, raw?: { bytes: Uint8Array; type: string }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = raw ? Buffer.from(raw.bytes) : body === undefined ? null : Buffer.from(JSON.stringify(body))
    const type = raw ? raw.type : 'application/json'
    const req = request({ socketPath: socketPath(), path, method, timeout: 60_000, headers: { ...authHeader(), ...(data ? { 'content-type': type, 'content-length': data.length } : {}) } }, res => {
      const parts: Buffer[] = []
      res.on('data', (d: Buffer) => parts.push(d))
      res.on('end', () => {
        const buf = Buffer.concat(parts)
        const ctype = String(res.headers['content-type'] ?? '')
        let parsed: unknown = null
        if (ctype.includes('json') && buf.length) {
          try {
            parsed = JSON.parse(buf.toString('utf8'))
          } catch (e) {
            log.warn('reply not json', { path, err: errorMessage(e) })
            parsed = buf.toString('utf8')
          }
        } else if (ctype.startsWith('image/')) parsed = new Uint8Array(buf)
        else if (buf.length) parsed = buf.toString('utf8')
        resolve({ status: res.statusCode ?? 0, type: ctype, body: parsed })
      })
    })
    req.on('timeout', () => req.destroy(new Error('dominusd gave no answer in 60 s')))
    req.on('error', reject)
    if (data) req.write(data)
    req.end()
  })
}

const answers = async (): Promise<boolean> => {
  try {
    return (await call('GET', '/v1/health')).status === 200
  } catch {
    return false
  }
}

// The repo the app was built in: desktop/dist/main.js is two folders down.
const repoRoot = (): string => process.env.DOMINUS_REPO ?? join(import.meta.dirname, '..', '..')

export async function ensureDaemon(waitMs = 8000): Promise<boolean> {
  if (await answers()) return true
  const bin = join(repoRoot(), 'ghostty', 'bin', 'dominusd')
  if (!existsSync(bin)) {
    log.error('dominusd missing', { path: bin })
    return false
  }
  log.info('dominusd starting', { path: bin })
  const child = spawn(bin, [], { detached: true, stdio: 'ignore' })
  child.on('error', err => log.error('dominusd not started', { err: errorMessage(err) }))
  child.unref()
  const end = Date.now() + waitMs
  while (Date.now() < end) {
    if (await answers()) return true
    await sleep(150)
  }
  log.error('dominusd not answering', { path: socketPath(), ms: waitMs })
  return false
}

export type Event = { type: string; data: unknown }

// Follows /v1/events for as long as the app runs: when the stream drops it
// says so, starts dominusd if it went away, and connects again.
export function follow(onEvent: (e: Event) => void): () => void {
  let stopped = false
  let current: ReturnType<typeof request> | null = null
  const connect = async (): Promise<void> => {
    let wait = 500
    while (!stopped) {
      const ok = await ensureDaemon()
      if (ok) {
        await new Promise<void>(done => {
          const req = request({ socketPath: socketPath(), path: '/v1/events', method: 'GET', headers: { ...authHeader(), accept: 'text/event-stream' } }, res => {
            onEvent({ type: 'connection', data: { isUp: true } })
            log.info('events connected', {})
            wait = 500
            let buf = ''
            res.setEncoding('utf8')
            res.on('data', (chunk: string) => {
              buf += chunk
              let i = buf.indexOf('\n\n')
              while (i >= 0) {
                const block = buf.slice(0, i)
                buf = buf.slice(i + 2)
                let type = 'message'
                let data = ''
                for (const line of block.split('\n')) {
                  if (line.startsWith('event: ')) type = line.slice(7)
                  else if (line.startsWith('data: ')) data += line.slice(6)
                }
                if (data) {
                  try {
                    onEvent({ type, data: JSON.parse(data) })
                  } catch (e) {
                    log.warn('event not json', { type, err: errorMessage(e) })
                  }
                }
                i = buf.indexOf('\n\n')
              }
            })
            res.on('end', () => done())
            res.on('error', () => done())
          })
          current = req
          req.on('error', err => {
            log.warn('events failed', { err: errorMessage(err) })
            done()
          })
          req.end()
        })
      }
      if (stopped) return
      onEvent({ type: 'connection', data: { isUp: false } })
      await sleep(wait)
      wait = Math.min(wait * 2, 10_000)
    }
  }
  void connect()
  return () => {
    stopped = true
    current?.destroy()
  }
}
