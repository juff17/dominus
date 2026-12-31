#!/usr/bin/env node
import { chmodSync, mkdirSync, unlinkSync } from 'node:fs'
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { carryOver } from '../agents/carry-over.ts'
import { claim, claimSoon, holds, release } from '../agents/lifetime.ts'
import { heldStarts } from '../agents/holds.ts'
import type { Job } from '../agents/stopped.ts'
import { createAgentd } from '../agents/tick.ts'
import { moveOld } from '../agents/marks.ts'
import { startDominusd } from '../core/api.ts'
import { packagesMissing } from '../release/packages.ts'
import { buildVersion, newBuildCheck, releaseBuild } from '../core/build.ts'
import { file, port } from '../core/contract.ts'
import { logCrashes } from '../core/crash.ts'
import { type JobRunner, jobRunner } from '../core/jobs.ts'
import { Level, errCode, logger } from '../core/log.ts'
import { LockHeld, lock } from '../core/lock.ts'
import { t } from '../core/text.ts'
import { CLAUDE_DIR, CONF, REVIEWED, RUN, STOPPED, VIEWED, bin } from '../core/paths.ts'
import { alivePid, ofProcess, readCmdline } from '../core/procfs.ts'
import { mcpApi } from '../mcp/client.ts'
import { type HttpMcp, httpMcp } from '../mcp/http.ts'
import type { CarryOn } from '../services/carry-on.ts'
import { loginId } from '../services/monitors/resume.ts'
import { noteLostStarts } from '../services/lost-starts.ts'
import { monitorsDir } from '../services/monitors/attach.ts'
import { writeNote } from '../services/notes.ts'
import { sharedEngine } from '../services/proposals/kinds.ts'
import { reviewChecker } from '../services/review.ts'
import { agentRoutes, servicesOf } from './agents.ts'
import { openCarryOn } from './carry-on.ts'
import { changeRoutes } from './changes.ts'
import { closePickRoutes, openClosePicks } from './close-picks.ts'
import { flagRoutes } from './flags.ts'
import { type Context, createContext } from './context.ts'
import { BOUND_ROUTES, MINTABLE, RouteScope, type Scope, type Tokens, UNWATCHED_ROUTE, isScope, tokens } from '../server/auth.ts'
import { CALLER_HEADER, callerOf } from '../server/caller.ts'
import { type Once, idempotency } from './idempotency.ts'
import { type Reply, type Route, Problem, eventStream, invalid, none, objectBody, ok, paramsAt, problemReply, requestOf, route, routeAt, send, str, strings } from '../server/http.ts'
import { type Diagrams, diagramRoutes, openDiagrams } from './diagrams.ts'
import { dictationRoutes } from './dictation.ts'
import { mediaRoutes, sweepPasted } from './media.ts'
import { loginRoutes, openLogins } from './logins.ts'
import { type McpAccess, mcpSessionRoutes, mcpSessions, processStart } from './mcp-sessions.ts'
import { monitorRoutes, openMonitors } from './monitors.ts'
import { proposalRoutes } from './proposals.ts'
import { approvalHistoryRoutes, openApprovalHistory } from './approval-history.ts'
import { settingsRoutes } from './settings.ts'
import { automationRoutes } from './automations.ts'
import { followTicketPrs, openTickets, ticketRoutes } from './tickets.ts'
import { draftRoutes, openDrafts } from './drafts.ts'
import { todoRoutes } from './todos.ts'
import { hubRoutes } from './hub.ts'
import { noteRoutes } from './notes.ts'
import { logRoutes, openLogs } from './logs.ts'
import { watcherRoutes } from './watchers.ts'
import { environmentRoutes, sweepTestRuns } from './environments.ts'
import { historyRoutes, openHistory, reopenWorld } from './history.ts'
import { openSessionLinks } from './session-links.ts'
import { openUsage } from './usage.ts'
import type { History } from '../agents/history.ts'
import { Wake, ownJobs } from './own-jobs.ts'
import { type Capped, SOONEST_MS, atMostEvery, retireAgentd, watchFolder } from './watch.ts'
import { moveCheckoutEnv } from '../settings/checkout-env.ts'
import { callerSnapshot } from '../services/snapshot.ts'

export const VERSION = '1'
export const BUILD = buildVersion()
export const IDLE_EXIT_MS = 60_000
const START_LOCK_MS = 8000
const CLAIM_WAIT_MS = 4000
const MCP_DRAIN_MS = 2000
const JOBS_STOP_MS = 3000
const MCP_CLOSED: McpAccess = { sessions: mcpSessions(), port: () => null }

const log = logger('dominusd')

export function routes(ctx: Context, tok: Tokens, past: History = openHistory(ctx), diagrams: Diagrams = openDiagrams(ctx, past), mcp: McpAccess = MCP_CLOSED, isCut: CarryOn['isWaiting'] = () => false): Route[] {
  const picks = openClosePicks(ctx)
  const monitors = openMonitors(ctx, picks)
  const tickets = openTickets(ctx)
  const drafts = openDrafts(ctx, tickets)
  const ticketTrail = { hosts: () => monitors.data.hosts, running: () => monitors.running(), past }
  followTicketPrs(ctx, tickets, ticketTrail)
  sweepTestRuns(ctx)
  const logins = openLogins(ctx)
  const agents = servicesOf(ctx)
  const approved = openApprovalHistory(ctx)
  const logs = openLogs(ctx, agents, isCut)
  const pastLinks = openSessionLinks(ctx, { approved, links: () => tickets.m.links, hosts: () => monitors.data.hosts })
  const reopening = { ...reopenWorld(ctx), onReopen: pastLinks.carry }
  return [
    route('POST', '/v1/tokens', RouteScope.Admin, async req => {
      const o = objectBody(await req.body())
      const name = str(o, 'name', { required: true }) ?? ''
      if (name.length > 80) throw invalid('name', 'a name of 80 characters at most')
      const asked = strings(o, 'scopes') ?? []
      if (!asked.length) throw invalid('scopes', 'name at least one scope')
      for (const s of asked) {
        if (!isScope(s) || !MINTABLE.includes(s)) throw invalid('scopes', `a token can’t be given ${s}`)
        if (!req.scopes.has(s)) throw forbidden(s)
      }
      const token = tok.mint(asked as Scope[], name)
      ctx.log.info('token minted', { id: name, scopes: asked })
      return ok({ token, scopes: asked }, 201)
    }),
    route('GET', '/v1/tokens', RouteScope.Admin, () => ok({ tokens: tok.list() })),
    route('DELETE', '/v1/tokens/{tokenName}', RouteScope.Admin, req => {
      if (!tok.revoke(req.params.tokenName)) throw new Problem(404, 'not-found', 'No token has that name')
      ctx.log.info('token revoked', { id: req.params.tokenName })
      return none()
    }),
    route('GET', '/v1/health', RouteScope.Public, () => ok({ version: VERSION, build: BUILD, pid: process.pid, agentdAt: ctx.state()?.at ?? 0, streams: ctx.streams(), mcpPort: mcp.port() })),
    ...mcpSessionRoutes(mcp),
    route('GET', '/v1/snapshot', RouteScope.Read, req => ok(req.caller ? callerSnapshot(ctx.snapshot(), req.caller, ctx.agents()) : ctx.snapshot())),
    route('GET', '/v1/agents', RouteScope.Read, () => ok({ agents: ctx.snapshot({ revs: false }).agents })),
    ...agentRoutes(ctx, agents),
    ...closePickRoutes(ctx, picks, () => monitors.data.hosts),
    ...changeRoutes(ctx),
    ...flagRoutes(ctx),
    ...proposalRoutes(ctx),
    ...approvalHistoryRoutes(ctx, approved),
    ...monitorRoutes(ctx, monitors),
    ...draftRoutes(ctx, drafts),
    ...ticketRoutes(ctx, tickets, ticketTrail, reopening),
    ...environmentRoutes(ctx),
    ...loginRoutes(ctx, logins, () => monitors.data.hosts),
    ...todoRoutes(ctx),
    ...settingsRoutes(ctx),
    ...hubRoutes(ctx),
    ...automationRoutes(ctx, { hosts: () => monitors.data.hosts, clones: () => monitors.data.checkouts, board: () => tickets.m.board }),
    ...mediaRoutes(ctx),
    ...dictationRoutes(ctx),
    ...diagramRoutes(ctx, diagrams),
    ...noteRoutes(ctx, logs.reports.dismissed),
    ...logRoutes(ctx, logs),
    ...watcherRoutes(ctx, logs),
    ...historyRoutes(ctx, past, { of: pastLinks.of, version: pastLinks.version, ticketUrl: tickets.svc.url }, reopening),
  ]
}

const forbidden = (scope: string): Problem => new Problem(403, 'forbidden', `This token can’t ${scope}`)
const notBound = (): Problem => new Problem(403, 'forbidden', 'The MCP server’s token can’t call this route')

function unauthorized(): Reply {
  const r = problemReply(new Problem(401, 'unauthorized', 'A token is needed', 'Send Authorization: Bearer and the token in api.token'))
  return { ...r, headers: { 'www-authenticate': 'Bearer' } } as Reply
}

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

const CHANGES_NOTHING: ReadonlySet<string> = new Set([UNWATCHED_ROUTE, 'POST /v1/dictation/sessions/{dictationId}/audio'])

export function handler(ctx: Context, table: Route[], touch: () => void, tok: Tokens, once: Once = idempotency(), requests: Inflight = inflight(), changed: () => void = () => {}) {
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
      const stream = eventStream(res, () => {
        drop()
        touch()
        log.debug('stream closed', { streams: ctx.streams() })
      })
      const header = req.headers.authorization
      const drop = ctx.subscribe({
        send: (event, data) => (tok.scopesOf(header)?.has('read') ? stream.send(event, data) : stream.close()),
        close: stream.close,
      })
      log.debug('stream opened', { streams: ctx.streams() })
      return
    }
    requests.start()
    let left = 2
    const settled = () => void (--left === 0 && requests.end())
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

async function once(): Promise<void> {
  const look = createAgentd({ readOnly: true })
  look.scanNow()
  await look.tick()
  await look.jobsListed()
  process.stdout.write(`${JSON.stringify(await look.tick(), null, 2)}\n`)
}

function isDominusd(pid: number): boolean {
  return alivePid(pid) && (ofProcess(pid, p => readCmdline(p))?.includes('daemon/dominusd.ts') ?? false)
}

async function main(): Promise<void> {
  logCrashes(log)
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
  for (const [from, to] of [[join(RUN, 'reviewed'), REVIEWED]]) {
    const moved = moveOld(from, to)
    if (moved) log.info('old marks moved', { from, to, moved })
  }
  let ctx: Context
  let tok: Tokens
  let past: History
  let diagrams: Diagrams
  const requests = inflight()
  let runner: JobRunner | undefined
  let refresh: Capped
  let server: Server
  let mcp: HttpMcp
  let carrying: CarryOn
  let jobs: Job[] | null = null
  const sessions = mcpSessions(processStart, join(RUN, 'mcp-sessions.json'))
  let lastUsed = Date.now()
  const touch = () => {
    lastUsed = Date.now()
  }
  try {
    if (!(await claimSoon(() => claim(pidFile, process.pid, isDominusd), () => answers(sock), CLAIM_WAIT_MS))) {
      log.debug('already running', { pid: process.pid })
      return
    }
    process.on('exit', () => release(pidFile, process.pid))
    if (await answers(sock)) {
      log.warn('socket already served', { path: sock })
      return
    }
    retireAgentd()
    carryOver(loginId(join(RUN, 'login')))
    moveCheckoutEnv(dirname(CONF))
    const made = createContext(log)
    ctx = made
    heldStarts.onChange(() => made.publish())
    noteLostStarts({
      holds: heldStarts,
      file: join(monitorsDir(), 'held-starts.json'),
      note: (title, message) => void writeNote(title, message, { session: '', pane: '', pid: process.pid }, { isKept: true }),
      later: (run, ms) => void setTimeout(run, ms).unref(),
      log,
    })
    tok = tokens()
    past = openHistory(ctx)
    diagrams = openDiagrams(ctx, past)
    carrying = openCarryOn(ctx, () => jobs)
    openUsage(ctx)
    mcp = httpMcp({ port: port('mcp'), callerOf: sessions.pidOf, apiFor: pid => mcpApi(pid, sock, file('mcpToken'), async () => true), touch })
    refresh = atMostEvery(SOONEST_MS, () => {
      made.publish()
      runner?.wake(Wake.Changed)
    })
    server = createServer(handler(ctx, routes(ctx, tok, past, diagrams, { sessions, port: mcp.port }, carrying.isWaiting), touch, tok, idempotency(), requests, refresh.ask))
    await listen(server, sock)
    mcp.start()
  } finally {
    starting()
  }
  try {
    sweepPasted()
  } catch (err) {
    log.warn('old images not swept', { err })
  }
  const agentd = createAgentd({
    review: reviewChecker({ dir: VIEWED }),
    onState: state => ctx.setState(state),
    onStep: at => ctx.stepped(at),
    onJobs: all => {
      jobs = all
      past.record(all)
    },
  })
  ctx.lastSaidFrom(agentd.lastSaid)
  const claudeSessions = watchFolder(join(CLAUDE_DIR, 'sessions'), refresh.ask)
  log.info('started', { pid: process.pid, path: sock, stay })

  const approvalsSettled = async () => {
    await ctx.settled()
    await sharedEngine().settled()
  }
  let stopping = false
  const stop = async (reason: string) => {
    if (stopping) {
      log.warn('stopped before tabs cleared', { pid: process.pid, reason })
      await approvalsSettled()
      sharedEngine().saveUnsaved()
      process.exit(0)
    }
    stopping = true
    refresh.stop()
    claudeSessions.stop()
    await Promise.all([mcp.drain(MCP_DRAIN_MS), runner?.stop(JOBS_STOP_MS)])
    mcp.close()
    server.close()
    const letGo = () => {
      try {
        unlinkSync(sock)
      } catch (err) {
        if (errCode(err) !== 'ENOENT') log.warn('socket not removed', { path: sock, err })
      }
      release(pidFile, process.pid)
    }
    if (reason === 'new code') {
      letGo()
      if (sessions.inUse()) startDominusd(releaseBuild() ? join(releaseBuild(), 'backend', 'bin', 'dominusd') : bin('dominusd'))
    }
    if (reason === 'new code' || reason === 'idle') {
      ctx.closeStreams()
      server.closeIdleConnections()
      await requests.idle()
    }
    server.closeAllConnections()
    agentd.stop()
    if (reason !== 'replaced' && reason !== 'new code') {
      await agentd.clearTabs()
      letGo()
    }
    await approvalsSettled()
    sharedEngine().saveUnsaved()
    log.info('stopped', { pid: process.pid, reason })
    process.exit(0)
  }
  const queued = new Set<string>()
  const stopOnceSettled = (reason: string, settled: () => Promise<unknown>, still: () => boolean = () => true) => {
    if (stopping || queued.has(reason)) return
    queued.add(reason)
    void settled().then(() => {
      queued.delete(reason)
      if (!stopping && still()) void stop(reason)
    })
  }
  const isAskingTrust = () => heldStarts.list().some(r => r.starts.some(s => !s.isAuto))
  const idleNow = () => !stay && !isAskingTrust() && !sharedEngine().hasUnsaved() && !carrying.isPending() && !ctx.streams() && !sessions.inUse() && Date.now() - lastUsed > IDLE_EXIT_MS
  const checkIdle = () => {
    if (!holds(pidFile, process.pid, alivePid)) return void stop('replaced')
    if (stay || carrying.isPending() || ctx.streams() || sessions.inUse()) return touch()
    if (idleNow()) stopOnceSettled('idle', approvalsSettled, idleNow)
  }
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => void stop(sig))
  const onNewCode = (from: string, to: string): void => {
    const missing = packagesMissing(dirname(CONF))
    if (missing.length) {
      log.error('new code not started', { to: to.slice(0, 12), err: 'packages missing', missing })
      writeNote(t('api.packagesTitle'), t('api.packagesMissing', { names: missing.join(', ') }), { session: '', pane: '', pid: process.pid }, { isKept: true })
      return
    }
    log.info('new code', { from: from.slice(0, 12), to: to.slice(0, 12) })
    stopOnceSettled('new code', () => Promise.all([approvalsSettled(), requests.idle()]))
  }
  const own = ownJobs({
    readAgents: async () => {
      claudeSessions.look()
      await agentd.step()
    },
    publish: () => {
      diagrams.sync()
      ctx.publish()
    },
    checkIdle,
    checkBuild: stay ? null : newBuildCheck(onNewCode),
  })
  runner = jobRunner([...ctx.jobs(), ...own], logger('jobs'))
  runner.start()
}

if (import.meta.main) await main()
