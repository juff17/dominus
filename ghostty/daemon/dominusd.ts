#!/usr/bin/env node
// dominusd: the one process that watches every Claude session (watch.ts,
// once agentd) and the API every Dominus client can use, served over HTTP on
// a Unix socket ($XDG_RUNTIME_DIR/agent-hub/api.sock, yours alone). What it
// does to agents runs the code the hub, the popups and the tray run
// (services/). docs/api/openapi.yaml describes every route. A second copy
// exits at once, so starting it is safe.
//
//   dominusd            run until, for a minute, no client follows its events
//                       (the hub, the rails, the popups) or calls it
//   dominusd --stay     run until stopped
//   dominusd --once     print one agent state and exit, changing nothing

import { chmodSync, mkdirSync, unlinkSync } from 'node:fs'
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { claim, holds, release } from '../agents/lifetime.ts'
import { createAgentd } from '../agents/tick.ts'
import { onNewBuild } from '../core/build.ts'
import { file } from '../core/contract.ts'
import { errCode, logger } from '../core/log.ts'
import { LockHeld, lock } from '../core/lock.ts'
import { RUN } from '../core/paths.ts'
import { alivePid } from '../core/procfs.ts'
import { agentRoutes, servicesOf } from './agents.ts'
import { type Context, createContext } from './context.ts'
import { MINTABLE, type Scope, type Tokens, isScope, tokens } from './auth.ts'
import { type Reply, type Route, Problem, eventStream, invalid, matchRoute, objectBody, ok, problemReply, requestOf, route, send, str, strings } from './http.ts'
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
// A start takes well under a second; a start lock older than this was left
// by a copy that died starting, and the next start takes it over.
const START_LOCK_MS = 8000

const log = logger('dominusd')

export function routes(ctx: Context, tok: Tokens): Route[] {
  const monitors = openMonitors(ctx)
  const tickets = openTickets(ctx)
  // One set of agent services for every route that acts on an agent, so a
  // prompt answered from the tray and from the hub at once is pressed once.
  const agents = servicesOf(ctx)
  return [
    // A token for another client, with read and act at most and never
    // more than the caller's own.
    route('POST', '/v1/tokens', 'admin', async req => {
      const o = objectBody(await req.body())
      const name = str(o, 'name', { required: true }) ?? ''
      const asked = strings(o, 'scopes') ?? []
      if (!asked.length) throw invalid('scopes', 'name at least one scope')
      for (const s of asked) {
        if (!isScope(s) || !MINTABLE.includes(s)) throw invalid('scopes', `a token can't be given ${s}`)
        if (!req.scopes.has(s)) throw forbidden(s)
      }
      const token = tok.mint(asked as Scope[], name.slice(0, 80))
      ctx.log.info('token minted', { id: name.slice(0, 80), scopes: asked })
      return ok({ token, scopes: asked }, 201)
    }),
    // Cheap: clients ask it whenever they haven't heard from dominusd lately.
    route('GET', '/v1/health', 'public', () => ok({ version: VERSION, pid: process.pid, agentdAt: ctx.state()?.at ?? 0, streams: ctx.streams() })),
    route('GET', '/v1/snapshot', 'read', () => ok(ctx.snapshot())),
    route('GET', '/v1/agents', 'read', () => ok({ agents: ctx.snapshot({ revs: false }).agents })),
    ...agentRoutes(ctx, agents),
    ...proposalRoutes(ctx),
    ...monitorRoutes(ctx, monitors),
    ...ticketRoutes(ctx, tickets),
    ...todoRoutes(ctx),
    ...settingsRoutes(ctx),
    ...mediaRoutes(ctx),
    ...trayRoutes(ctx, agents),
  ]
}

const forbidden = (scope: string): Problem => new Problem(403, 'forbidden', `This token can't ${scope}`)

// No token, or one dominusd doesn't know: it says how to send one.
function unauthorized(): Reply {
  const r = problemReply(new Problem(401, 'unauthorized', 'A token is needed', 'Send Authorization: Bearer and the token in api.token'))
  return { ...r, headers: { 'www-authenticate': 'Bearer' } } as Reply
}

// The handler for one request: 401 without a token it knows, 403 when the
// token lacks the route's scope, else the route's reply, a problem for
// anything it threw, 404 for no such path, 405 for a path without that
// method.
export function handler(ctx: Context, table: Route[], touch: () => void, tok: Tokens) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    touch()
    const started = performance.now()
    const url = new URL(req.url ?? '/', 'http://dominusd')
    const method = req.method ?? 'GET'
    const scopes = tok.scopesOf(req.headers.authorization)
    if (url.pathname === '/v1/events' && method === 'GET' && !scopes?.has('read')) {
      send(res, scopes ? problemReply(forbidden('read')) : unauthorized())
      return
    }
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
      const { route: r, params } = matchRoute(table, method, url.pathname)
      if (r.scope !== 'public' && !scopes) {
        const reply = unauthorized()
        status = reply.status
        return send(res, reply)
      }
      if (r.scope !== 'public' && !scopes?.has(r.scope)) throw forbidden(r.scope)
      const reply = await r.handler(requestOf(req, params, url, scopes ?? new Set()))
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
  // Out of the folder the client that started it was in: a worktree that's
  // removed later would leave every program dominusd runs without one.
  process.chdir(process.env.HOME || homedir())
  const stay = process.argv.includes('--stay')
  const sock = file('api')
  const pidFile = file('dominusdPid')
  for (const dir of [join(RUN, 'reviewed'), join(RUN, 'stopped')]) mkdirSync(dir, { recursive: true })
  // Every client that sees dominusd gone starts one, at once: after a crash
  // they all find the same stale pid file, and two could both claim it and
  // each write a token and bind the socket. One starts at a time, so the
  // next finds the first running.
  let starting: () => void
  try {
    starting = await lock(`${pidFile}.start`, { staleMs: START_LOCK_MS, log })
  } catch (err) {
    if (!(err instanceof LockHeld)) throw err
    log.debug('another copy starting', { pid: process.pid })
    return
  }
  let ctx: Context
  let tok: Tokens
  let server: Server
  let lastUsed = Date.now()
  const touch = () => {
    lastUsed = Date.now()
  }
  try {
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
    ctx = createContext(log)
    // A new token for this run, written beside the socket before it listens.
    tok = tokens()
    server = createServer(handler(ctx, routes(ctx, tok), touch, tok))
    await listen(server, sock)
  } finally {
    starting()
  }
  const agentd = createAgentd({ onState: state => ctx.setState(state), onStep: at => ctx.stepped(at) })
  const ticks = ticker(stepper(agentd))
  const publish = setInterval(() => ctx.publish(), PUBLISH_MS)
  log.info('started', { pid: process.pid, path: sock, stay })

  let stopping = false
  let stopFollowing = () => {}
  const stop = async (reason: string) => {
    if (stopping) {
      // A second signal, for a tmux that hangs: out at once.
      log.warn('stopped before tabs cleared', { pid: process.pid, reason })
      process.exit(0)
    }
    stopping = true
    stopFollowing()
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
    // The socket and the pid file go before the actions still running end
    // (an approval can take minutes), so a client can start the next
    // dominusd at once. Replaced, both are the copy that holds the pid file's.
    if (reason !== 'replaced') {
      try {
        unlinkSync(sock)
      } catch (err) {
        if (errCode(err) !== 'ENOENT') log.warn('socket not removed', { path: sock, err })
      }
      release(pidFile, process.pid)
    }
    await ctx.settled()
    log.info('stopped', { pid: process.pid, reason })
    process.exit(0)
  }
  const idle = setInterval(() => {
    if (!holds(pidFile, process.pid, alivePid)) return void stop('replaced')
    // The hub, the rails and the popups each hold a stream open.
    if (stay || ctx.streams()) return touch()
    if (Date.now() - lastUsed > IDLE_EXIT_MS) void stop('idle')
  }, 5000)
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => void stop(sig))
  // A pull or a merge moved the checkout on: the next client starts a
  // dominusd on the new code, rather than this one serving the old for days.
  // The actions still running end first: a push the tray's Approve is
  // waiting on isn't cut off for a restart.
  if (!stay)
    stopFollowing = onNewBuild((from, to) => {
      log.info('new code', { from: from.slice(0, 12), to: to.slice(0, 12) })
      void ctx.settled().then(() => stop('new code'))
    })
}

if (import.meta.main) await main()
