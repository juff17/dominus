#!/usr/bin/env node
import { chmodSync, mkdirSync, unlinkSync } from 'node:fs'
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { carryOver, forgetOldPanes } from '../agents/carry-over.ts'
import { claim, claimSoon, holds, release } from '../agents/lifetime.ts'
import { heldStarts } from '../agents/holds.ts'
import type { Job as BgJob } from '../agents/stopped.ts'
import { type Agentd, createAgentd } from '../agents/tick.ts'
import { moveOld } from '../agents/marks.ts'
import { call, startDominusd } from '../core/api.ts'
import { packagesMissing } from '../release/packages.ts'
import { newBuildCheck, releaseBuild } from '../core/build.ts'
import { file, port } from '../core/contract.ts'
import { logCrashes } from '../core/crash.ts'
import { type JobRunner, jobRunner } from '../core/jobs.ts'
import { rec, writeAtomic } from '../core/json.ts'
import { Level, errCode, logger } from '../core/log.ts'
import { LockHeld, lock } from '../core/lock.ts'
import { t } from '../core/text.ts'
import { CLAUDE_DIR, CONF, REVIEWED, RUN, STOPPED, VIEWED, bin } from '../core/paths.ts'
import { alivePid, ofProcess, readCmdline } from '../core/procfs.ts'
import { mcpApi } from '../mcp/client.ts'
import { type HttpMcp, httpMcp } from '../mcp/http.ts'
import { type Connected, connect } from './connect.ts'
import type { Hub } from './context.ts'
import { forbidden } from './own-routes.ts'
import { BOUND_ROUTES, RouteScope, type Tokens, UNWATCHED_ROUTE, tokens } from '../server/auth.ts'
import { CALLER_HEADER, callerOf } from '../server/caller.ts'
import { type Once, idempotency } from './idempotency.ts'
import { ACTION_FAILED, Problem, type Reply, type Route, eventStream, invalid, paramsAt, problemReply, requestOf, routeAt, send } from '../server/http.ts'
import { mcpSessions, processStart } from './mcp-sessions.ts'
import { Wake, ownJobs } from './own-jobs.ts'
import { type Refresh, refresher, retireAgentd, watchFolder } from './watch.ts'
import { moveCheckoutEnv } from '../settings/checkout-env.ts'
import { moveOldStoreOnce, writeNote } from '../services/workspace/public.ts'
import { type Data, startData } from '../services/data/public.ts'
import { refuse } from './refuse.ts'
import { loginId } from '../core/login-id.ts'
import { reviewChecker } from '../services/approvals/public.ts'
import { monitorsDir } from '../services/monitors/public.ts'
import { noteLostStarts } from '../services/agents/public.ts'

export const IDLE_EXIT_MS = 60_000
const START_LOCK_MS = 8000
const CLAIM_WAIT_MS = 4000
const MCP_DRAIN_MS = 2000
const JOBS_STOP_MS = 3000
const SENDING = join(RUN, 'dominusd.sending')
const TRY_AGAIN_MS = 15_000

const log = logger('dominusd')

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

export function handler(ctx: Pick<Hub, 'agents' | 'subscribe' | 'streams'>, table: readonly Route[], touch: () => void, tok: Tokens, once: Once = idempotency(), requests: Inflight = inflight(), changed: () => void = () => {}) {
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
  let connected: Connected
  let data: Data
  let tok: Tokens
  const requests = inflight()
  let runner: JobRunner | undefined
  let refresh: Refresh
  let server: Server
  let mcp: HttpMcp
  let agentd: Agentd | undefined
  let bgJobs: BgJob[] | null = null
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
    process.on('exit', () => {
      release(pidFile, process.pid)
      release(SENDING, process.pid)
    })
    if (await answers(sock)) {
      log.warn('socket already served', { path: sock })
      return
    }
    retireAgentd()
    carryOver()
    moveOldStoreOnce()
    const started = await startData({ onDamage: () => void process.kill(process.pid, 'SIGTERM') })
    if ('refused' in started) {
      log.error('data not opened', { err: started.refused })
      await listen(createServer(refuse(started.refused)), sock)
      setTimeout(() => process.exit(0), TRY_AGAIN_MS)
      return
    }
    data = started.data
    process.on('exit', data.close)
    data.watch(watchFolder)
    forgetOldPanes(loginId(join(RUN, 'login')))
    moveCheckoutEnv(dirname(CONF))
    noteLostStarts({
      holds: heldStarts,
      file: join(monitorsDir(), 'held-starts.json'),
      note: (title, message) => void writeNote(title, message, { session: '', pane: '', pid: process.pid }, { isKept: true }),
      later: (run, ms) => void setTimeout(run, ms).unref(),
      log,
    })
    tok = tokens()
    mcp = httpMcp({ port: port('mcp'), callerOf: sessions.pidOf, apiFor: pid => mcpApi(pid, sock, file('mcpToken'), async () => true), touch })
    connected = connect({ log, tokens: tok, mcp: { sessions, port: mcp.port }, bgJobs: () => bgJobs, lastSaid: a => agentd?.lastSaid(a) ?? null, data })
    const { publish } = connected.hub
    heldStarts.onChange(publish)
    refresh = refresher({ publish, wake: () => runner?.wake(Wake.Changed) })
    server = createServer(handler(connected.hub, connected.module.routes, touch, tok, idempotency(), requests, refresh.written))
    await listen(server, sock)
    mcp.start()
  } finally {
    starting()
  }
  try {
    connected.sweepImages()
  } catch (err) {
    log.warn('old images not swept', { err })
  }
  const { hub: ctx, module, engine, carryOn: carrying, past, syncDiagrams } = connected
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
  const claudeSessions = watchFolder(join(CLAUDE_DIR, 'sessions'), refresh.noticed)
  log.info('started', { pid: process.pid, path: sock, stay })

  const markSending = () => {
    if (!engine.isSending()) return
    try {
      writeAtomic(SENDING, String(process.pid))
    } catch (err) {
      log.error('sending not marked', { path: SENDING, err })
    }
  }
  const approvalsSettled = async () => {
    markSending()
    await ctx.settled()
    await engine.settled()
  }
  let stopping = false
  const stop = async (reason: string) => {
    if (stopping) {
      log.warn('stopped before tabs cleared', { pid: process.pid, reason })
      await approvalsSettled()
      engine.saveUnsaved()
      process.exit(0)
    }
    stopping = true
    markSending()
    refresh.stop()
    claudeSessions.stop()
    const jobsStopped = runner?.stop(JOBS_STOP_MS)
    await mcp.drain(MCP_DRAIN_MS)
    markSending()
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
      await requests.idle()
      await jobsStopped
      markSending()
      await approvalsSettled()
      engine.saveUnsaved()
      watching.stop()
      data.close()
      letGo()
      if (sessions.inUse()) startDominusd(releaseBuild() ? join(releaseBuild(), 'backend', 'bin', 'dominusd') : bin('dominusd'))
    }
    if (reason === 'new code' || reason === 'idle') {
      ctx.closeStreams()
      server.closeIdleConnections()
      await requests.idle()
    }
    server.closeAllConnections()
    await jobsStopped
    markSending()
    watching.stop()
    if (reason !== 'replaced' && reason !== 'new code') {
      await watching.clearTabs()
      letGo()
    }
    if (reason !== 'new code') {
      await approvalsSettled()
      engine.saveUnsaved()
    }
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
  const idleNow = () => !stay && !isAskingTrust() && !engine.hasUnsaved() && !carrying.isPending() && !ctx.streams() && !sessions.inUse() && Date.now() - lastUsed > IDLE_EXIT_MS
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
      await watching.step()
    },
    publish: () => {
      syncDiagrams()
      ctx.publish()
    },
    checkIdle,
    checkBuild: stay ? null : newBuildCheck(onNewCode),
  })
  runner = jobRunner([...module.jobs, ...own], logger('jobs'))
  runner.start()
}

if (import.meta.main) await main()
