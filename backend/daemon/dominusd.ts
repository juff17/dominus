#!/usr/bin/env node
// dominusd: the one process that watches every Claude session (watch.ts,
// once agentd) and the API every Dominus client can use, served over HTTP on
// a Unix socket ($XDG_RUNTIME_DIR/agent-hub/api.sock, yours alone). What it
// does to agents runs the shared code in services/. docs/api/openapi.yaml
// describes every route. A second copy exits at once, so starting it is
// safe.
//
//   dominusd            run until, for a minute, no client follows its events
//                       (the desktop app, the tray) or calls it
//   dominusd --stay     run until stopped
//   dominusd --once     print one agent state and exit, changing nothing

import { chmodSync, mkdirSync, unlinkSync } from 'node:fs'
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { claim, holds, release } from '../agents/lifetime.ts'
import { createAgentd } from '../agents/tick.ts'
import { moveOld } from '../agents/marks.ts'
import { onNewBuild } from '../core/build.ts'
import { file } from '../core/contract.ts'
import { logCrashes } from '../core/crash.ts'
import { errCode, logger } from '../core/log.ts'
import { LockHeld, lock } from '../core/lock.ts'
import { REVIEWED, RUN, STOPPED, TRAY_LISTS, VIEWED } from '../core/paths.ts'
import { alivePid, readCmdline } from '../core/procfs.ts'
import { reviewChecker } from '../services/review.ts'
import { agentRoutes, servicesOf } from './agents.ts'
import { changeRoutes } from './changes.ts'
import { type Context, createContext } from './context.ts'
import { BOUND_ROUTES, MINTABLE, type Scope, type Tokens, isScope, tokens } from './auth.ts'
import { CALLER_HEADER, callerOf, callerSnapshot } from './caller.ts'
import { type Once, idempotency } from './idempotency.ts'
import { type Reply, type Route, Problem, eventStream, invalid, matchRoute, none, objectBody, ok, problemReply, requestOf, route, send, str, strings } from './http.ts'
import { mediaRoutes, sweepPasted } from './media.ts'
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
  // prompt answered from the tray and the desktop app at once is pressed once.
  const agents = servicesOf(ctx)
  return [
    // A token for another client, with read and act at most and never
    // more than the caller's own. Minting a name again replaces its token.
    route('POST', '/v1/tokens', 'admin', async req => {
      const o = objectBody(await req.body())
      const name = str(o, 'name', { required: true }) ?? ''
      if (name.length > 80) throw invalid('name', 'a name of 80 characters at most')
      const asked = strings(o, 'scopes') ?? []
      if (!asked.length) throw invalid('scopes', 'name at least one scope')
      for (const s of asked) {
        if (!isScope(s) || !MINTABLE.includes(s)) throw invalid('scopes', `a token can't be given ${s}`)
        if (!req.scopes.has(s)) throw forbidden(s)
      }
      const token = tok.mint(asked as Scope[], name)
      ctx.log.info('token minted', { id: name, scopes: asked })
      return ok({ token, scopes: asked }, 201)
    }),
    route('GET', '/v1/tokens', 'admin', () => ok({ tokens: tok.list() })),
    // Revoked at once: the next call with it is a 401.
    route('DELETE', '/v1/tokens/{tokenName}', 'admin', req => {
      if (!tok.revoke(req.params.tokenName)) throw new Problem(404, 'not-found', 'No token has that name')
      ctx.log.info('token revoked', { id: req.params.tokenName })
      return none()
    }),
    // Cheap: clients ask it whenever they haven't heard from dominusd lately.
    route('GET', '/v1/health', 'public', () => ok({ version: VERSION, pid: process.pid, agentdAt: ctx.state()?.at ?? 0, streams: ctx.streams() })),
    route('GET', '/v1/snapshot', 'read', req => ok(req.caller ? callerSnapshot(ctx.snapshot(), req.caller, ctx.agents()) : ctx.snapshot())),
    route('GET', '/v1/agents', 'read', () => ok({ agents: ctx.snapshot({ revs: false }).agents })),
    ...agentRoutes(ctx, agents),
    ...changeRoutes(ctx),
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
const notBound = (): Problem => new Problem(403, 'forbidden', "The MCP server's token can't call this route")

// No token, or one dominusd doesn't know: it says how to send one.
function unauthorized(): Reply {
  const r = problemReply(new Problem(401, 'unauthorized', 'A token is needed', 'Send Authorization: Bearer and the token in api.token'))
  return { ...r, headers: { 'www-authenticate': 'Bearer' } } as Reply
}

// The requests being answered, so a planned stop sends every reply under
// way (an approval a client waits on) before it closes the connections.
export type Inflight = { start: () => void; end: () => void; idle: () => Promise<void> }
export function inflight(): Inflight {
  let n = 0
  let waiting: (() => void)[] = []
  return {
    start: () => void n++,
    end: () => {
      n = Math.max(0, n - 1)
      if (n) return
      for (const w of waiting) w()
      waiting = []
    },
    idle: () => (n ? new Promise<void>(r => void waiting.push(r)) : Promise.resolve()),
  }
}

// The handler for one request: 401 without a token it knows, 403 when the
// token lacks the route's scope, or is caller-bound and the route isn't one
// it may call or the caller isn't an agent dominusd watches, else the
// route's reply, a problem for anything it threw, 404 for no such path, 405
// for a path without that method.
export function handler(ctx: Context, table: Route[], touch: () => void, tok: Tokens, once: Once = idempotency(), requests: Inflight = inflight()) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    touch()
    const started = performance.now()
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://dominusd')
    } catch {
      // //[ and the like: Node's parser takes them, URL doesn't.
      send(res, problemReply(new Problem(400, 'bad-path', 'That path cannot be read')))
      return
    }
    const method = req.method ?? 'GET'
    const grant = tok.grantOf(req.headers.authorization)
    const scopes = grant?.scopes ?? null
    // The stream's snapshots are everyone's: a caller-bound token reads its
    // own through GET /v1/snapshot.
    if (url.pathname === '/v1/events' && method === 'GET' && (!scopes?.has('read') || grant?.isCallerBound)) {
      send(res, scopes ? problemReply(grant?.isCallerBound ? notBound() : forbidden('read')) : unauthorized())
      return
    }
    if (url.pathname === '/v1/events' && method === 'GET') {
      const stream = eventStream(res, () => {
        drop()
        touch()
        log.debug('stream closed', { streams: ctx.streams() })
      })
      // The token is asked again before each send: one revoked (or minted
      // anew) since the stream opened hears no more.
      const header = req.headers.authorization
      const drop = ctx.subscribe({
        send: (event, data) => (tok.scopesOf(header)?.has('read') ? stream.send(event, data) : stream.close()),
        close: stream.close,
      })
      log.debug('stream opened', { streams: ctx.streams() })
      return
    }
    // Answered once the handler has settled and the reply has gone out (or
    // the client went): a client that hung up mid-approval doesn't let a
    // restart cut off the approval its handler still runs.
    requests.start()
    let left = 2
    const settled = () => void (--left === 0 && requests.end())
    res.once('close', settled)
    let status = 500
    try {
      const { route: r, params } = matchRoute(table, method, url.pathname)
      if (r.scope !== 'public' && !scopes) {
        const reply = unauthorized()
        status = reply.status
        return send(res, reply)
      }
      if (r.scope !== 'public' && !scopes?.has(r.scope)) throw forbidden(r.scope)
      if (grant?.isCallerBound && !BOUND_ROUTES.has(`${r.method} ${r.path}`)) throw notBound()
      const caller = grant?.isCallerBound ? callerOf(req.headers[CALLER_HEADER], ctx.agents()) : null
      const request = requestOf(req, params, url, scopes ?? new Set(), caller)
      // Every MCP server shares one token: the agent is part of who asked,
      // so one agent's key never answers another's call.
      const call = { who: `${req.headers.authorization ?? ''}${caller ? `\n${caller.id}` : ''}`, method, path: `${url.pathname}${url.search}`, body: request.raw }
      const reply = await once(req.headers['idempotency-key'], call, async () => r.handler(request))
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
      settled()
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

// A copy of dominusd at `pid`: one killed hard leaves its pid file, and the
// pid may since be another program's, which mustn't keep dominusd out.
function isDominusd(pid: number): boolean {
  if (!alivePid(pid)) return false
  try {
    return readCmdline(pid).includes('daemon/dominusd.ts')
  } catch {
    // Not ours to read (another user's): not ours at all.
    return false
  }
}

async function main(): Promise<void> {
  // Clients start it with no stderr: a crash is said in its log or nowhere.
  logCrashes(log)
  if (process.argv.includes('--once')) return once()
  // Out of the folder the client that started it was in: a worktree that's
  // removed later would leave every program dominusd runs without one.
  process.chdir(process.env.HOME || homedir())
  const stay = process.argv.includes('--stay')
  const sock = file('api')
  const pidFile = file('dominusdPid')
  for (const dir of [REVIEWED, STOPPED]) mkdirSync(dir, { recursive: true })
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
  // Before 2026-12 the review marks and the tray's lists were in the runtime
  // folder, which logout clears. Moved by the one copy starting.
  for (const [from, to] of [[join(RUN, 'reviewed'), REVIEWED], [join(RUN, 'tray.json'), TRAY_LISTS]]) {
    const moved = moveOld(from, to)
    if (moved) log.info('old marks moved', { from, to, moved })
  }
  let ctx: Context
  let tok: Tokens
  const requests = inflight()
  let server: Server
  let lastUsed = Date.now()
  const touch = () => {
    lastUsed = Date.now()
  }
  try {
    if (!claim(pidFile, process.pid, isDominusd)) {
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
    // New tokens for this run, yours and the MCP server's, written beside
    // the socket before it listens.
    tok = tokens()
    server = createServer(handler(ctx, routes(ctx, tok), touch, tok, idempotency(), requests))
    await listen(server, sock)
  } finally {
    starting()
  }
  try {
    sweepPasted()
  } catch (err) {
    log.warn('old images not swept', { err })
  }
  const agentd = createAgentd({ review: reviewChecker({ dir: VIEWED }), onState: state => ctx.setState(state), onStep: at => ctx.stepped(at) })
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
    // Replaced, the socket and the pid file are the copy that holds the pid
    // file's. Otherwise they go before the replies and actions still under
    // way end (an approval can take minutes), so a client can start the
    // next dominusd at once: for new code at once, as the next copy draws
    // the same glyphs; else once this one has cleared its glyphs, which
    // would clear the next one's too.
    const letGo = () => {
      try {
        unlinkSync(sock)
      } catch (err) {
        if (errCode(err) !== 'ENOENT') log.warn('socket not removed', { path: sock, err })
      }
      release(pidFile, process.pid)
    }
    if (reason === 'new code') letGo()
    // A planned stop sends the replies under way first: a client waiting on
    // an approval hears how it went. The streams close now, so clients go
    // to the next copy.
    if (reason === 'new code' || reason === 'idle') {
      ctx.closeStreams()
      server.closeIdleConnections()
      await requests.idle()
    }
    server.closeAllConnections()
    await ticks.ended
    agentd.stop()
    // The next copy draws the glyphs again: clearing them would only make
    // them blink.
    if (reason !== 'replaced' && reason !== 'new code') {
      await agentd.clearTabs()
      letGo()
    }
    await ctx.settled()
    log.info('stopped', { pid: process.pid, reason })
    process.exit(0)
  }
  // A stop that waits for work under way first, queued once per reason: a
  // second, queued while the first waited, would take stop()'s "second
  // signal" way out mid-drain. `still` is asked again once the work is done.
  const queued = new Set<string>()
  const stopOnceSettled = (reason: string, settled: () => Promise<unknown>, still: () => boolean = () => true) => {
    if (stopping || queued.has(reason)) return
    queued.add(reason)
    void settled().then(() => {
      queued.delete(reason)
      if (!stopping && still()) void stop(reason)
    })
  }
  const idleNow = () => !stay && !ctx.streams() && Date.now() - lastUsed > IDLE_EXIT_MS
  const idle = setInterval(() => {
    if (!holds(pidFile, process.pid, alivePid)) return void stop('replaced')
    // The desktop app and the tray each hold a stream open.
    if (stay || ctx.streams()) return touch()
    // A client that came while an action ran keeps it up.
    if (idleNow()) stopOnceSettled('idle', () => ctx.settled(), idleNow)
  }, 5000)
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => void stop(sig))
  // A pull or a merge moved the checkout on: the next client starts a
  // dominusd on the new code, rather than this one serving the old for days.
  // The actions still running end first: a push the tray's Approve is
  // waiting on isn't cut off for a restart.
  if (!stay)
    stopFollowing = onNewBuild((from, to) => {
      log.info('new code', { from: from.slice(0, 12), to: to.slice(0, 12) })
      stopOnceSettled('new code', () => Promise.all([ctx.settled(), requests.idle()]))
    })
}

if (import.meta.main) await main()
