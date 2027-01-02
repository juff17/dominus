#!/usr/bin/env node
import { chmodSync, mkdirSync, unlinkSync } from 'node:fs'
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { carryOver, forgetOldPanes } from '../agents/carry-over.ts'
import { claim, claimSoon, holds, release } from '../agents/lifetime.ts'
import { heldStarts } from '../agents/holds.ts'
import { dropSendingMark, markSending } from '../agents/sending.ts'
import type { Job as BgJob } from '../agents/stopped.ts'
import { type Agentd, createAgentd } from '../agents/tick.ts'
import { moveOld } from '../agents/marks.ts'
import { call, waits } from '../core/api.ts'
import { StartedBy, dominusdInUse, startDominusd } from '../core/start.ts'
import { file, port } from '../core/contract.ts'
import { logCrashes } from '../core/crash.ts'
import { type JobRunner, jobRunner } from '../core/jobs.ts'
import { rec } from '../core/json.ts'
import { Level, errCode, logger } from '../core/log.ts'
import { LockHeld, lock } from '../core/lock.ts'
import { t } from '../core/text.ts'
import { CLAUDE_DIR, CONF, REVIEWED, STOPPED, VIEWED } from '../core/paths.ts'
import { alivePid } from '../core/procfs.ts'
import { watchPath } from '../core/watching.ts'
import { mcpApi } from '../mcp/client.ts'
import { type HttpMcp, httpMcp } from '../mcp/http.ts'
import { type Connected, connect } from './connect.ts'
import type { Hub } from './context.ts'
import { forbidden } from './own-routes.ts'
import { BOUND_ROUTES, RouteScope, type Tokens, UNWATCHED_ROUTE, tokens } from '../server/auth.ts'
import { CALLER_HEADER, callerOf } from '../server/caller.ts'
import { type Once, idempotency } from './idempotency.ts'
import { idleCheck, isAnythingAwaited } from './idle.ts'
import { type OwnSocket, ownSocket } from './own-socket.ts'
import { type Requests, openRequests } from './requests.ts'
import { StopReason, type Stopping, stopping } from './stopping.ts'
import { ACTION_FAILED, Problem, type Reply, type Route, eventStream, invalid, paramsAt, problemReply, requestOf, routeAt, send } from '../server/http.ts'
import { mcpSessions, processStart } from './mcp-sessions.ts'
import { Wake, ownJobs } from './own-jobs.ts'
import { type Refresh, refresher, retireAgentd } from './watch.ts'
import { moveCheckoutEnv } from '../settings/checkout-env.ts'
import { moveOldStoreOnce, writeNote } from '../services/workspace/public.ts'
import { type Data, startData } from '../services/data/public.ts'
import { refusing } from './refuse.ts'
import { isDominusd, stillSending, waitFor } from './before.ts'
import { loginId } from '../core/login-id.ts'
import { reviewChecker } from '../services/approvals/public.ts'
import { monitorsDir } from '../services/monitors/public.ts'
import { noteLostStarts } from '../services/agents/public.ts'

const START_LOCK_MS = 8000
const CLAIM_WAIT_MS = 4000
const TRY_AGAIN_MS = 15_000

const log = logger('dominusd')

const finishing = (): Problem => new Problem(503, 'finishing', t('api.finishingTitle'), t('api.finishing'))
const notBound = (): Problem => new Problem(403, 'forbidden', 'The MCP server’s token can’t call this route')

function unauthorized(): Reply {
  const r = problemReply(new Problem(401, 'unauthorized', 'A token is needed', 'Send Authorization: Bearer and the token in api.token'))
  return { ...r, headers: { 'www-authenticate': 'Bearer' } } as Reply
}

const STOP_ROUTE = 'POST /v1/stop'
const WHILE_FINISHING: ReadonlySet<string> = new Set([STOP_ROUTE, UNWATCHED_ROUTE])
const CHANGES_NOTHING: ReadonlySet<string> = new Set([UNWATCHED_ROUTE, STOP_ROUTE, 'POST /v1/load/turns', 'POST /v1/dictation/sessions/{dictationId}/audio'])

export function handler(ctx: Pick<Hub, 'agents' | 'subscribe' | 'streams'>, table: readonly Route[], touch: () => void, tok: Tokens, once: Once = idempotency(), requests: Requests = openRequests(), changed: () => void = () => {}) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    touch()
    const started = performance.now()
    const method = req.method ?? 'GET'
    const grant = tok.grantOf(req.headers.authorization)
    const scopes = grant?.scopes ?? null
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://dominusd')
    } catch (err) {
      log.debug('request path unreadable', { err })
      send(res, !scopes ? unauthorized() : problemReply(grant?.isCallerBound ? notBound() : new Problem(400, 'bad-path', 'Couldn’t read that path')))
      return
    }
    if (url.pathname === '/v1/events' && method === 'GET' && (!scopes?.has('read') || grant?.isCallerBound)) {
      send(res, scopes ? problemReply(grant?.isCallerBound ? notBound() : forbidden('read')) : unauthorized())
      return
    }
    if (url.pathname === '/v1/events' && method === 'GET') {
      const changes = url.searchParams.get('changes') ?? 'false'
      if (changes !== 'true' && changes !== 'false') return send(res, problemReply(invalid('changes', 'changes must be true or false')))
      const stream = eventStream(res, () => {
        drop()
        touch()
        log.debug('stream closed', { streams: ctx.streams() })
      })
      const header = req.headers.authorization
      const reader = { send: (event: string, data: unknown) => (tok.scopesOf(header)?.has('read') ? stream.send(event, data) : stream.close()), close: stream.close }
      const drop = ctx.subscribe(reader, { takesChanges: changes === 'true' })
      log.debug('stream opened', { streams: ctx.streams() })
      return
    }
    const end = requests.begin(`${method} ${url.pathname}${waits(url.search) ? '?wait=true' : ''}`, method !== 'GET')
    let left = 2
    const settled = () => void (--left === 0 && end())
    res.once('close', settled)
    let status = 500
    try {
      const r = routeAt(table, method, url.pathname)
      if (!scopes && (r instanceof Problem || r.scope !== RouteScope.Public)) {
        const reply = unauthorized()
        status = reply.status
        return send(res, reply)
      }
      if (r instanceof Problem) throw grant?.isCallerBound ? new Problem(403, 'forbidden', r.message) : r
      if (r.scope !== RouteScope.Public && !scopes?.has(r.scope)) throw forbidden(r.scope)
      const name = `${r.method} ${r.path}`
      if (grant?.isCallerBound && !BOUND_ROUTES.has(name)) throw notBound()
      if (method !== 'GET' && !WHILE_FINISHING.has(name) && requests.areChangesRefused()) throw finishing()
      const caller = grant?.isCallerBound && name !== UNWATCHED_ROUTE && r.scope !== RouteScope.Public ? callerOf(req.headers[CALLER_HEADER], ctx.agents()) : null
      const request = requestOf(req, paramsAt(r, url.pathname), url, scopes ?? new Set(), caller)
      const call = { who: `${req.headers.authorization ?? ''}${caller ? `\n${caller.id}` : name === UNWATCHED_ROUTE ? `\n${req.headers[CALLER_HEADER]}` : ''}`, method, path: `${url.pathname}${url.search}`, body: request.raw }
      const reply = await once(req.headers['idempotency-key'], call, async () => r.handler(request))
      status = reply.status
      if ('stream' in reply) {
        res.off('close', settled)
        settled()
      }
      send(res, reply)
      if (method === 'GET' || status >= 400 || CHANGES_NOTHING.has(name)) return
      changed()
      if ('outcome' in reply) void reply.outcome?.then(changed)
    } catch (err) {
      const p = err instanceof Problem ? err : null
      if (p?.type === ACTION_FAILED) changed()
      if (!p) log.error('request failed', { method, path: url.pathname, err })
      const reply = problemReply(p ?? new Problem(500, 'internal', 'Something went wrong', err instanceof Error ? err.message : String(err)))
      status = reply.status
      if (!res.headersSent) send(res, reply)
      else res.end()
    } finally {
      settled()
      if (log.enabled(Level.Debug)) log.debug('request served', { method, path: url.pathname, status, ms: Math.round(performance.now() - started) })
    }
  }
}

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

async function askedAgents(): Promise<unknown> {
  let agents: unknown
  try {
    agents = rec((await call('GET', '/v1/agents')).body).agents
  } catch (err) {
    log.debug('no dominusd to ask', { err })
  }
  return agents
}

async function readAgents(): Promise<unknown> {
  if (dominusdInUse()) throw new Error(t('api.notInUse'))
  const started = await startData()
  if ('refused' in started) throw new Error(started.refused)
  try {
    const look = createAgentd({ readOnly: true })
    look.scanNow()
    await look.tick()
    await look.jobsListed()
    return await look.tick()
  } finally {
    started.data.close()
  }
}

const once = async (): Promise<void> => void process.stdout.write(`${JSON.stringify((await askedAgents()) ?? (await readAgents()), null, 2)}\n`)

const tellUser = (title: string, message: string): void => void writeNote(title, message, { session: '', pane: '', pid: process.pid }, { isKept: true })

async function main(): Promise<void> {
  logCrashes(log)
  delete process.env.NODE_COMPILE_CACHE
  if (process.argv.includes('--once')) return once()
  process.chdir(process.env.HOME || homedir())
  const stay = process.argv.includes('--stay')
  const sock = file('api')
  const pidFile = file('dominusdPid')
  for (const dir of [REVIEWED, STOPPED]) mkdirSync(dir, { recursive: true })
  let starting: () => void
  try {
    starting = await lock(`${pidFile}.start`, { staleMs: START_LOCK_MS, log })
  } catch (err) {
    if (!(err instanceof LockHeld)) throw err
    log.debug('another copy starting', { pid: process.pid })
    return
  }
  let connected: Connected
  let data: Data
  let tok: Tokens
  const requests = openRequests()
  let runner: JobRunner | undefined
  let life: Stopping | undefined
  let refresh: Refresh
  let server: Server
  let socket: OwnSocket
  let mcp: HttpMcp
  let agentd: Agentd | undefined
  let bgJobs: BgJob[] | null = null
  const sessions = mcpSessions(processStart, file('mcpSessions'))
  const lastUsed = { at: Date.now() }
  const touch = () => {
    lastUsed.at = Date.now()
  }
  try {
    if (!(await claimSoon(() => claim(pidFile, process.pid, isDominusd), () => answers(sock), CLAIM_WAIT_MS))) {
      log.debug('already running', { pid: process.pid })
      return
    }
    process.on('exit', () => {
      release(pidFile, process.pid)
      dropSendingMark()
    })
    if (await answers(sock)) {
      log.warn('socket already served', { path: sock })
      return
    }
    const inUse = stay ? null : dominusdInUse()
    if (inUse) {
      log.warn('not the version in use', { path: CONF, inUse })
      release(pidFile, process.pid)
      starting()
      startDominusd(inUse, StartedBy.Itself)
      return
    }
    const before = stillSending()
    if (before) {
      starting()
      await waitFor(before, s => listen(s, sock))
    }
    retireAgentd()
    carryOver()
    for (const [from, to] of [[file('oldReviewed'), REVIEWED], [file('oldStopped'), STOPPED], [file('oldStopRequests'), file('stopRequests')]]) {
      const moved = moveOld(from, to)
      if (moved) log.info('old marks moved', { from, to, moved })
    }
    moveOldStoreOnce()
    const started = await startData({ onDamage: () => void process.kill(process.pid, 'SIGTERM') })
    if ('refused' in started) {
      log.error('data not opened', { err: started.refused })
      await listen(refusing(started.refused), sock)
      setTimeout(() => process.exit(0), TRY_AGAIN_MS)
      return
    }
    data = started.data
    process.on('exit', data.close)
    data.watch(watchPath)
    forgetOldPanes(loginId(file('login')))
    moveCheckoutEnv(dirname(CONF))
    noteLostStarts({
      holds: heldStarts,
      file: join(monitorsDir(), 'held-starts.json'),
      note: tellUser,
      later: (run, ms) => void setTimeout(run, ms).unref(),
      log,
    })
    tok = tokens()
    mcp = httpMcp({ port: port('mcp'), callerOf: sessions.pidOf, apiFor: pid => mcpApi(pid, sock, file('mcpToken'), async () => true), touch })
    connected = connect({ log, tokens: tok, mcp: { sessions, port: mcp.port }, bgJobs: () => bgJobs, lastSaid: a => agentd?.lastSaid(a) ?? null, data, stop: by => {
      connected.letLoadGo()
      void life?.finish(by)
    }, isEnding: () => life?.isEnding() ?? false })
    const { publish } = connected.hub
    heldStarts.onChange(publish)
    refresh = refresher({ publish, wake: () => runner?.wake(Wake.Changed) })
    server = createServer(handler(connected.hub, connected.module.routes, touch, tok, idempotency(), requests, refresh.written))
    await listen(server, sock)
    socket = ownSocket(sock, server)
    mcp.start()
  } finally {
    starting()
  }
  try {
    connected.sweepImages()
  } catch (err) {
    log.warn('old images not swept', { err })
  }
  const { hub: ctx, module, engine, carryOn: carrying, past, isResuming, isInstalling, syncDiagrams } = connected
  const watching = createAgentd({
    review: reviewChecker({ dir: VIEWED }),
    onState: state => ctx.setState(state),
    onStep: at => ctx.stepped(at),
    onJobs: all => {
      bgJobs = all
      past.record(all)
    },
  })
  agentd = watching
  const claudeSessions = watchPath(join(CLAUDE_DIR, 'sessions'), refresh.noticed)
  log.info('started', { pid: process.pid, path: sock, stay })

  const keepMark = () => {
    if (engine.isSending() || ctx.isBusy()) markSending()
    else dropSendingMark()
  }
  engine.onSending(keepMark)
  ctx.onIdle(keepMark)
  let checkIdle: (() => Promise<void>) | undefined
  runner = jobRunner([...module.jobs, ...ownJobs({
    readAgents: async () => {
      claudeSessions.look()
      await watching.step()
    },
    publish: () => {
      syncDiagrams()
      ctx.publish()
    },
    checkIdle: () => checkIdle?.(),
  })], logger('jobs'))
  const stops = stopping({
    engine,
    hub: ctx,
    requests,
    runner,
    mcp,
    server: { close: socket.close, closeIdleConnections: () => server.closeIdleConnections(), closeAllConnections: () => server.closeAllConnections() },
    watching,
    stopLooking: () => {
      connected.letLoadGo()
      refresh.stop()
      claudeSessions.stop()
    },
    markSending: keepMark,
    note: tellUser,
    closeData: data.close,
    letGo: () => {
      socket.remove()
      release(pidFile, process.pid)
    },
    exit: () => process.exit(0),
    log,
  })
  life = stops
  checkIdle = idleCheck({
    hasPlace: () => socket.isOurs() && holds(pidFile, process.pid, alivePid),
    isUsed: () => stay || carrying.isPending() || ctx.streams() > 0 || sessions.inUse(),
    isAwaited: () => isAnythingAwaited({ holds: heldStarts, engine, data, isResuming, isInstalling }),
    isStopping: stops.isStopping,
    settled: stops.settled,
    replaced: () => void stops.stop(StopReason.Replaced),
    stop: () => void stops.stop(StopReason.Idle),
  }, lastUsed)
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => void stops.stop(sig))
  runner.start()
}

if (import.meta.main) await main()
