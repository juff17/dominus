import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync } from 'node:fs'
import { type IncomingMessage, type ServerResponse, STATUS_CODES, createServer } from 'node:http'
import type { Duplex } from 'node:stream'
import { errCode, errorMessage, logger } from '../core/log.ts'
import { isRecord, writeAtomic } from '../core/json.ts'
import { alivePid } from '../core/procfs.ts'
import { type Pipe, findChromium, isSandboxFailure, launchChromium } from './chromium.ts'
import { mux } from './mux.ts'
import { PROFILES, SOCKETS, profileOf, recordOf, socketOf } from './paths.ts'
import { inputOf, viewer } from './view.ts'
import { type Ws, accept, handshakeProblem } from './ws.ts'

export const IDLE_MS = 10 * 60_000
const IDLE_CHECK_MS = 30_000
const READY_MS = 20_000
const BODY_MOST = 64 * 1024
const ID = /^[0-9a-f]{16}$/

const log = logger('browser')

export type HostOptions = {
  id: string
  caller: number
  sockets?: string
  profiles?: string
  findExe?: () => string | null
  launch?: (exe: string, profile: string, isSandboxed: boolean) => Pipe
  idleMs?: number
  readyMs?: number
  alive?: (pid: number) => boolean
}

export type Host = { socket: string; close: () => Promise<void> }

export type BrowserRecord = { id: string; caller: number; host: number; socket: string; at: number }

export function readRecord(text: string): BrowserRecord | null {
  try {
    const v: unknown = JSON.parse(text)
    if (!isRecord(v) || typeof v.id !== 'string' || !ID.test(v.id)) return null
    if (![v.caller, v.host, v.at].every(n => typeof n === 'number' && Number.isInteger(n) && n >= 0) || typeof v.socket !== 'string') return null
    return { id: v.id, caller: v.caller as number, host: v.host as number, socket: v.socket, at: v.at as number }
  } catch {
    return null
  }
}

export const isSocket = (path: string): boolean => {
  try {
    return lstatSync(path).isSocket()
  } catch {
    return false
  }
}

const removeQuietly = (path: string, how: 'file' | 'dir') => {
  try {
    if (how === 'dir') rmSync(path, { recursive: true, force: true })
    else unlinkSync(path)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('browser file not removed', { path, err })
  }
}

function recordAt(path: string): BrowserRecord | null {
  try {
    return readRecord(readFileSync(path, 'utf8'))
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.debug('browser record unreadable', { path, err })
    return null
  }
}

export function sweep(sockets = SOCKETS(), profiles = PROFILES(), alive: (pid: number) => boolean = alivePid): string[] {
  const names = (dir: string) => {
    try {
      return readdirSync(dir)
    } catch {
      return []
    }
  }
  const made = names(profiles)
  const listed = names(sockets)
  const live = new Set<string>()
  for (const name of listed.filter(n => n.endsWith('.json'))) {
    const id = name.slice(0, -5)
    const r = recordAt(recordOf(id, sockets))
    if (r && r.id === id && alive(r.host)) live.add(id)
  }
  const gone = [...new Set([...listed.map(n => n.replace(/\.(sock|json)$/, '')), ...made])].filter(id => ID.test(id) && !live.has(id))
  for (const id of gone) {
    if (isSocket(socketOf(id, sockets))) removeQuietly(socketOf(id, sockets), 'file')
    removeQuietly(recordOf(id, sockets), 'file')
    removeQuietly(profileOf(id, profiles), 'dir')
  }
  return gone
}

const tail = (text: string): string => text.trim().split('\n').slice(-3).join(' | ').slice(0, 400)

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0
    const parts: Buffer[] = []
    req.on('data', (b: Buffer) => {
      size += b.length
      if (size > BODY_MOST) {
        reject(new Error('body too big'))
        req.destroy()
        return
      }
      parts.push(b)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'))
      } catch {
        reject(new Error('body is not JSON'))
      }
    })
    req.on('error', reject)
  })
}

const reply = (res: ServerResponse, status: number, body?: unknown) => {
  if (body === undefined) {
    res.writeHead(status)
    res.end()
    return
  }
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

export async function startHost(o: HostOptions): Promise<Host> {
  const sockets = o.sockets ?? SOCKETS()
  const profiles = o.profiles ?? PROFILES()
  const findExe = o.findExe ?? (() => findChromium())
  const launch = o.launch ?? launchChromium
  const idleMs = o.idleMs ?? IDLE_MS
  const readyMs = o.readyMs ?? READY_MS
  const alive = o.alive ?? alivePid
  const socket = socketOf(o.id, sockets)
  const record = recordOf(o.id, sockets)
  const profile = profileOf(o.id, profiles)

  let current: Pipe | null = null
  let starting: Promise<void> | null = null
  let client: Ws | null = null
  let isClaimed = false
  let isClosing = false
  let closing: Promise<void> | null = null
  let quitting: Pipe | null = null
  let lastUsed = Date.now()
  const touch = () => {
    lastUsed = Date.now()
  }
  const m = mux(text => current?.send(text))
  const view = viewer(m)

  const gone = (pipe: Pipe, code: number | null, stderr: string) => {
    if (current !== pipe) return
    current = null
    m.reset()
    client?.close(1011, 'browser closed')
    view.stopped()
    if (quitting === pipe || isClosing) log.info('browser stopped', { id: o.id, exit: code })
    else log.warn('browser exited', { id: o.id, exit: code, err: tail(stderr) })
  }

  const boot = async (): Promise<void> => {
    const exe = findExe()
    if (!exe) throw new Error('no Chrome or Chromium was found')
    mkdirSync(profile, { recursive: true, mode: 0o700 })
    const started = Date.now()
    for (const isSandboxed of [true, false]) {
      const pipe = launch(exe, profile, isSandboxed)
      current = pipe
      let exit: { code: number | null; stderr: string } | null = null
      const exited = new Promise<'exited'>(resolve =>
        pipe.onExit((code, stderr) => {
          exit = { code, stderr }
          resolve('exited')
          gone(pipe, code, stderr)
        }),
      )
      pipe.onMessage(text => {
        if (current === pipe) m.fromBrowser(text)
      })
      const ready = m.call('Browser.getVersion').then(
        () => 'ready' as const,
        () => 'failed' as const,
      )
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<'late'>(resolve => {
        timer = setTimeout(() => resolve('late'), readyMs)
      })
      const how = await Promise.race([ready, exited, late])
      clearTimeout(timer)
      if (how === 'ready') {
        log.info('browser started', { id: o.id, cmd: [exe], pid: pipe.pid, sandbox: isSandboxed, ms: Date.now() - started })
        view.started()
        return
      }
      quitting = pipe
      pipe.kill()
      await exited
      const stderr = (exit as { stderr: string } | null)?.stderr ?? ''
      if (isSandboxed && how === 'exited' && isSandboxFailure(stderr)) {
        log.warn('browser sandbox off', { id: o.id, cmd: [exe], err: tail(stderr) })
        continue
      }
      throw new Error(how === 'late' ? `${exe} did not answer in ${Math.round(readyMs / 1000)}s` : `${exe} exited: ${tail(stderr) || 'no output'}`)
    }
  }
  const ensure = async (): Promise<void> => {
    if (current && !starting) return
    starting ??= boot().finally(() => {
      starting = null
    })
    return starting
  }
  const stopBrowser = async () => {
    const pipe = current
    if (!pipe) return
    quitting = pipe
    const exited = new Promise<void>(resolve => pipe.onExit(() => resolve()))
    pipe.kill()
    await exited
  }

  const refuse = (socket: Duplex, status: number, why: string) => {
    if (!socket.writable) return socket.destroy()
    socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${why}\n`)
  }
  const upgrade = async (req: IncomingMessage, sock: Duplex, head: Buffer) => {
    sock.on('error', err => {
      log.debug('playwright socket failed', { id: o.id, err })
      sock.destroy()
    })
    touch()
    const path = new URL(req.url ?? '/', 'http://browser').pathname
    if (path !== '/cdp') return refuse(sock, 404, 'Only /cdp takes a websocket')
    const bad = handshakeProblem(req)
    if (bad) return refuse(sock, 400, bad)
    if (isClaimed) return refuse(sock, 409, 'Another Playwright is already connected to this browser')
    isClaimed = true
    try {
      await ensure()
    } catch (err) {
      isClaimed = false
      log.error('browser not started', { id: o.id, err })
      return refuse(sock, 503, `The session browser could not start: ${errorMessage(err)}`)
    }
    if (sock.destroyed || isClosing) {
      isClaimed = false
      return
    }
    const ws = accept(req, sock, head)
    client = ws
    m.attachClient(ws.send)
    ws.onMessage(text => {
      touch()
      m.fromClient(text)
    })
    ws.onClose(() => {
      if (client !== ws) return
      client = null
      isClaimed = false
      m.detachClient(current !== null)
      touch()
      log.info('playwright disconnected', { id: o.id })
    })
    log.info('playwright connected', { id: o.id })
  }

  const request = async (req: IncomingMessage, res: ServerResponse) => {
    touch()
    const path = new URL(req.url ?? '/', 'http://browser').pathname
    const route = `${req.method} ${path}`
    if (route === 'GET /state') return reply(res, 200, { isRunning: current !== null, ...view.tabs() })
    if (route === 'GET /view') {
      res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' })
      let isBusy = false
      const remove = view.add({
        send: e => {
          if (res.write(`${JSON.stringify(e)}\n`) || isBusy) return
          isBusy = true
          res.once('drain', () => {
            isBusy = false
          })
        },
        isBusy: () => isBusy,
      })
      req.on('close', () => {
        remove()
        touch()
      })
      return
    }
    if (route === 'POST /input' || route === 'POST /tab') {
      let body: unknown
      try {
        body = await readBody(req)
      } catch (err) {
        return reply(res, 400, { title: errorMessage(err) })
      }
      if (route === 'POST /tab') {
        const tab = isRecord(body) ? body.tab : undefined
        if (tab !== null && (typeof tab !== 'string' || !tab)) return reply(res, 400, { title: 'tab is a tab id, or null to follow the agent' })
        view.pick(tab)
        return reply(res, 204)
      }
      const e = inputOf(body)
      if (!e) return reply(res, 400, { title: 'Not an input event' })
      try {
        await view.input(e)
      } catch (err) {
        return reply(res, 409, { title: errorMessage(err) })
      }
      return reply(res, 204)
    }
    reply(res, 404, { title: 'No such path' })
  }

  const server = createServer((req, res) => {
    request(req, res).catch(err => {
      log.error('browser request failed', { id: o.id, err })
      if (!res.headersSent) reply(res, 500, { title: errorMessage(err) })
      else res.end()
    })
  })
  server.on('upgrade', (req, sock, head) => {
    upgrade(req, sock, head).catch(err => {
      log.error('browser upgrade failed', { id: o.id, err })
      sock.destroy()
    })
  })

  sweep(sockets, profiles, alive)
  mkdirSync(sockets, { recursive: true, mode: 0o700 })
  chmodSync(sockets, 0o700)
  const held = recordAt(record)
  if (held && held.host !== process.pid && alive(held.host)) throw new Error(`browser ${o.id} is already hosted by pid ${held.host}`)
  if (isSocket(socket)) unlinkSync(socket)
  writeAtomic(record, `${JSON.stringify({ id: o.id, caller: o.caller, host: process.pid, socket, at: Date.now() } satisfies BrowserRecord)}\n`, 0o600)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socket, () => {
      server.off('error', reject)
      resolve()
    })
  })
  chmodSync(socket, 0o600)
  log.info('browser host started', { id: o.id, caller: o.caller, path: socket })

  const idle = setInterval(() => {
    if (!current || client || view.count() || Date.now() - lastUsed < idleMs) return
    log.info('browser idle', { id: o.id, ms: Date.now() - lastUsed })
    void stopBrowser()
  }, IDLE_CHECK_MS)
  idle.unref()

  return {
    socket,
    close: () => {
      closing ??= (async () => {
        isClosing = true
        clearInterval(idle)
        client?.close(1001, 'session ended')
        server.close()
        server.closeAllConnections()
        await stopBrowser()
        if (recordAt(record)?.host !== process.pid) {
          log.warn('browser files left to their host', { id: o.id, path: record })
          return
        }
        removeQuietly(socket, 'file')
        removeQuietly(record, 'file')
        removeQuietly(profile, 'dir')
        log.info('browser host stopped', { id: o.id })
      })()
      return closing
    },
  }
}
