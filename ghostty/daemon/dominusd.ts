#!/usr/bin/env node
// dominusd: the one process that watches every Claude session (watch.ts,
// once agentd) and the API every Dominus client can use, served over HTTP on
// a Unix socket ($XDG_RUNTIME_DIR/agent-hub/api.sock, yours alone). What it
// does to agents runs the code the hub, the popups and the tray run
// (services/). docs/api/openapi.yaml describes every route. A second copy
// exits at once, so starting it is safe.
//
//   dominusd            run until, for a minute, no hub or rail is registered
//                       in clients/ and no API client has used it
//   dominusd --stay     run until stopped
//   dominusd --once     print one agent state and exit, changing nothing

import { chmodSync, mkdirSync, unlinkSync } from 'node:fs'
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from 'node:http'
import { dirname } from 'node:path'
import { join } from 'node:path'
import { claim, clientsAlive, holds, release } from '../agents/lifetime.ts'
import { createAgentd } from '../agents/tick.ts'
import { file } from '../core/contract.ts'
import { errCode, logger } from '../core/log.ts'
import { RUN } from '../core/paths.ts'
import { alivePid } from '../core/procfs.ts'
import { agentRoutes } from './agents.ts'
import { type Context, createContext } from './context.ts'
import { type Route, Problem, eventStream, ok, problemReply, requestOf, route, send } from './http.ts'
import { mediaRoutes } from './media.ts'
import { monitorRoutes, openMonitors } from './monitors.ts'
import { proposalRoutes } from './proposals.ts'
import { settingsRoutes } from './settings.ts'
import { openTickets, ticketRoutes } from './tickets.ts'
import { todoRoutes } from './todos.ts'
import { trayRoutes } from './tray.ts'
import { retireAgentd, stepper, ticker } from './watch.ts'

export const VERSION = '1'
export const IDLE_EXIT_MS = 60_000
// Proposals and notes are files the agent tick doesn't look at.
const PUBLISH_MS = 1000

const log = logger('dominusd')

export function routes(ctx: Context): Route[] {
  const monitors = openMonitors(ctx)
  const tickets = openTickets(ctx)
  return [
    route('GET', '/v1/health', () => ok({ version: VERSION, pid: process.pid, agentdAt: ctx.snapshot().at, streams: ctx.streams() })),
    route('GET', '/v1/snapshot', () => ok(ctx.snapshot())),
    route('GET', '/v1/agents', () => ok({ agents: ctx.snapshot().agents })),
    ...agentRoutes(ctx),
    ...proposalRoutes(ctx),
    ...monitorRoutes(ctx, monitors),
    ...ticketRoutes(ctx, tickets),
    ...todoRoutes(ctx),
    ...settingsRoutes(ctx),
    ...mediaRoutes(ctx),
    ...trayRoutes(ctx),
  ]
}

// The handler for one request: a route's reply, a problem for anything it
// threw, 404 for no such path, 405 for a path without that method.
export function handler(ctx: Context, table: Route[], touch: () => void) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    touch()
    const started = performance.now()
    const url = new URL(req.url ?? '/', 'http://dominusd')
    const method = req.method ?? 'GET'
    if (url.pathname === '/v1/events' && method === 'GET') {
      const stream = eventStream(res, () => {
        drop()
        touch()
        log.debug('stream closed', { streams: ctx.streams() })
      })
      const drop = ctx.subscribe(stream)
      log.debug('stream opened', { streams: ctx.streams() })
      return
    }
    let status = 500
    try {
      const hits = table.filter(r => r.pattern.test(url.pathname))
      const r = hits.find(h => h.method === method)
      if (!r) throw hits.length ? new Problem(405, 'method-not-allowed', `${method} is not allowed here`) : new Problem(404, 'not-found', 'No such route')
      const m = r.pattern.exec(url.pathname) ?? []
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1] ?? '')]))
      const reply = await r.handler(requestOf(req, params, url))
      status = reply.status
      send(res, reply)
    } catch (err) {
      const p = err instanceof Problem ? err : null
      if (!p) log.error('request failed', { method, path: url.pathname, err })
      const reply = problemReply(p ?? new Problem(500, 'internal', 'Something went wrong', err instanceof Error ? err.message : String(err)))
      status = reply.status
      if (!res.headersSent) send(res, reply)
      else res.end()
    } finally {
      if (log.enabled('debug')) log.debug('request served', { method, path: url.pathname, status, ms: Math.round(performance.now() - started) })
    }
  }
}

// Whether something answers on the socket: a socket file left by a copy
// that died answers nothing and may be removed.
export function answers(path: string): Promise<boolean> {
  return new Promise(resolve => {
    const req = request({ socketPath: path, path: '/v1/health', timeout: 1000 }, res => {
      res.resume()
      resolve(res.statusCode === 200)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
    req.end()
  })
}

export async function listen(server: Server, path: string): Promise<void> {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  try {
    unlinkSync(path)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err
  }
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })
  chmodSync(path, 0o600)
}

// A look for debugging, beside a running dominusd: it writes nothing that
// one would, so the two can't disagree.
async function once(): Promise<void> {
  const look = createAgentd({ readOnly: true })
  look.scanNow()
  await look.tick()
  await look.jobsListed()
  process.stdout.write(`${JSON.stringify(await look.tick(), null, 2)}\n`)
}

async function main(): Promise<void> {
  if (process.argv.includes('--once')) return once()
  const stay = process.argv.includes('--stay')
  const sock = file('api')
  const pidFile = file('dominusdPid')
  const clients = join(RUN, 'clients')
  for (const dir of [clients, join(RUN, 'reviewed'), join(RUN, 'stopped')]) mkdirSync(dir, { recursive: true })
  if (!claim(pidFile, process.pid, alivePid)) {
    log.debug('already running', { pid: process.pid })
    return
  }
  process.on('exit', () => release(pidFile, process.pid))
  if (await answers(sock)) {
    log.warn('socket already served', { path: sock })
    return
  }
  retireAgentd()
  const ctx = createContext(log)
  let lastUsed = Date.now()
  const touch = () => {
    lastUsed = Date.now()
  }
  const server = createServer(handler(ctx, routes(ctx), touch))
  await listen(server, sock)
  const agentd = createAgentd({ onState: state => ctx.setState(state) })
  const ticks = ticker(stepper(agentd))
  const publish = setInterval(() => ctx.publish(), PUBLISH_MS)
  log.info('started', { pid: process.pid, path: sock, stay })

  let stopping = false
  const stop = async (reason: string) => {
    if (stopping) {
      // A second signal, for a tmux that hangs: out at once.
      log.warn('stopped before tabs cleared', { pid: process.pid, reason })
      process.exit(0)
    }
    stopping = true
    clearInterval(publish)
    clearInterval(idle)
    ticks.stop()
    server.close()
    server.closeAllConnections()
    await ticks.ended
    agentd.stop()
    // The copy that holds the pid file keeps the glyphs; clearing them
    // would only make them blink.
    if (reason !== 'replaced') await agentd.clearTabs()
    await ctx.settled()
    try {
      unlinkSync(sock)
    } catch (err) {
      if (errCode(err) !== 'ENOENT') log.warn('socket not removed', { path: sock, err })
    }
    log.info('stopped', { pid: process.pid, reason })
    process.exit(0)
  }
  const idle = setInterval(() => {
    if (!holds(pidFile, process.pid, alivePid)) return void stop('replaced')
    if (stay || ctx.streams() || clientsAlive(clients, alivePid)) return touch()
    if (Date.now() - lastUsed > IDLE_EXIT_MS) void stop('idle')
  }, 5000)
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => void stop(sig))
}

if (import.meta.main) await main()
