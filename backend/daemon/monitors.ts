import { spawn } from 'node:child_process'
import { createHost } from '../agents/coders/host.ts'
import { monitorsOf } from '../agents/board.ts'
import { markStopped } from '../agents/client.ts'
import { file } from '../core/contract.ts'
import { gitSync } from '../core/git.ts'
import { errorMessage, logger, warnOnce } from '../core/log.ts'
import { sharedEngine } from '../services/proposals/kinds.ts'
import { processes } from '../core/procfs.ts'
import { fileVersion, filesVersion } from '../core/versions.ts'
import { join } from 'node:path'
import { jsonCall } from '../core/forge.ts'
import { run } from '../core/proc.ts'
import { CLAUDE_DIR, JOBS_DIR, JOBS_SOCKET, RUN, claudeBin } from '../core/paths.ts'
import { tmuxOf } from '../core/tmux.ts'
import { claimRestart, restartedDir } from '../agents/respawn.ts'
import { findTranscript, transcriptReader } from '../agents/tail.ts'
import { attachedFile, monitorsDir } from '../services/monitors/attach.ts'
import { handoffsFile, readHandoffs, recordHandoff, settledHandoff } from '../services/monitors/handoff.ts'
import { handoffPart } from '../core/prompts/monitor.ts'
import { typedPart } from '../settings/prompts.ts'
import { readTurns } from './transcript.ts'
import { autoWatcher, forgeCall } from '../services/monitors/autowatch.ts'
import { inUse } from '../services/monitors/cache.ts'
import { followedShas, savedBase } from '../services/monitors/follows.ts'
import { ProposalStatus, readProposals } from '../agents/proposals.ts'
import { t } from '../core/text.ts'
import { type AttachOptions, UNTILS } from '../services/monitors/attach.ts'
import { type Monitors, monitors, monitorsWorld } from '../services/monitors/model.ts'
import { attachDefaults, effortChoices } from '../services/monitors/options.ts'
import { MODEL_IDS } from '../settings/models.ts'
import { dropNote, readNotes, writeNote } from '../services/notes.ts'
import { openedPr } from '../services/monitors/opened.ts'
import { redMain } from '../services/monitors/red-main.ts'
import { closable } from '../services/agents.ts'
import { sessionOf } from '../services/owner.ts'
import { closeOverWatches } from '../services/monitors/watch-over.ts'
import { targetEnd } from '../services/monitors/watch-end.ts'
import { prBase } from '../services/watchers/babysit.ts'
import { lockHeld } from '../services/watchers/shared.ts'
import { mergeCleanup, wantsMerges } from '../services/merge-cleanup.ts'
import { authorLine, authorOf } from '../services/monitors/links.ts'
import type { HostResult } from '../services/monitors/forge.ts'
import { mergeWatch } from '../services/monitors/merges.ts'
import type { AgainResult } from '../agents/holds.ts'
import { type Watching, loginId, monitorResumer, resumeArgv, wasCutShort } from '../services/monitors/resume.ts'
import { BgWhatKind, startInBackground } from '../services/launch.ts'
import { servicesOf } from './agents.ts'

const picked = <T extends string>(o: Record<string, unknown>, key: string, values: readonly T[]): T | undefined => (str(o, key) ? oneOf(o, key, values) : undefined)
import { type Gate, type Pipe, gateKey, gateSig, keepMsOf, parsePipeTarget, pipeKey, shownGates, shownPipe } from '../services/monitors/pipelines.ts'
import { repoKey } from '../services/monitors/checkout.ts'
import { MonitorKind, parsePrUrl, roleCounts, sameUrl } from '../services/monitors/rows.ts'
import { stopMonitor, stopMonitorCheck } from '../services/monitors/stop.ts'
import { JobCan, type PipeJob, type PipeRead, RETRIES, canOf, canRetryAll, isMissing, isProduction } from '../services/monitors/jobs.ts'
import { retryJob } from '../services/monitors/retry.ts'
import { type Result, warn } from '../services/result.ts'
import { pipeFrom } from '../settings/pipe-from.ts'
import { load as settings, settingsFile } from '../settings/settings.ts'
import { type Context, actionBody } from './context.ts'
import { agentsPart } from './context.ts'
import { Problem, type Route, conflict, flag, imagesOf, invalid, isObj, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'
import { MonitorState } from '../agents/classify.ts'
import { RouteScope } from './auth.ts'


const POLL_TICK_MS = 5000

export function openMonitors(ctx: Context): Monitors {
  const projects = join(CLAUDE_DIR, 'projects')
  const log = logger('monitors')
  const authorLinesOf = (url: string, openedBy?: string): string => {
    const a = authorOf(url, ctx.agents(), ctx.listedPrsOf, openedBy)
    const handoffs = readHandoffs(url, handoffsFile(), log)
    if (!a) return handoffPart(handoffs, [])
    const transcript = findTranscript(projects, { sessionId: a.id, cwd: a.cwd, coder: a.coder })
    const said = transcript ? readTurns(transcript, a.cwd, a.coder).flatMap(turn => (turn.role === 'user' ? [typedPart(turn.text)] : [])) : []
    return [authorLine(a, transcript), handoffPart(handoffs, said)].filter(Boolean).join('\n')
  }
  const m = monitors(monitorsWorld(), () => ctx.agents(), readProposals, authorLinesOf)
  m.findClones()
  ctx.prsFrom(() => m.data.hosts)
  setInterval(() => {
    try {
      m.poll()
    } catch (err) {
      warnOnce(log, 'prs poll failed', err)
    }
  }, POLL_TICK_MS).unref()
  sharedEngine().onSettled(p => {
    const settled = settledHandoff(p)
    if (!settled) return
    recordHandoff(settled.url, settled.handoff, Date.now(), handoffsFile(), log)
    log.info('handoff saved', { id: p.id, kind: p.kind, chars: settled.handoff.text.length })
  })
  sharedEngine().onSettled(p => {
    const opened = openedPr(p)
    if (!opened) return
    const { forge, url } = opened
    void m
      .startOpened(opened)
      .catch(err => log.error('opened pr monitor not started', { id: url, err: errorMessage(err) }))
      .then(() => {
        log.info('prs read after open', { id: p.id, forge })
        return m.refreshForge(forge)
      })
      .catch(err => log.warn('prs not read after open', { id: p.id, forge, err: errorMessage(err) }))
  })
  watchMerges(ctx, m, log)
  closeEnded(ctx, m, log)
  resumeMonitors(ctx, log)
  autoWatcher({
    settings,
    hosts: () => m.data.hosts,
    refreshPrs: m.refreshPrs,
    running: m.running,
    babysitting: m.babysitting,
    monitorDue: m.monitorDue,
    followed: () => followedShas(Date.now()),
    baseOf: savedBase,
    checkouts: () => m.data.checkouts,
    call: forgeCall(jsonCall(run, 30_000)),
    watch: url => m.watchPipe(url, { auto: true }),
    file: join(monitorsDir(), 'autowatch.json'),
    now: Date.now,
    log,
  }).start()
  redMain({
    settings,
    hosts: () => m.data.hosts,
    checkouts: () => m.data.checkouts,
    call: forgeCall(jsonCall(run, 30_000)),
    note: (title, message, url) => writeNote(title, message, { session: '', pane: '', pid: process.pid }, { url, isKept: true }).file,
    dropNote: id => void (readNotes().some(n => n.file === id) && dropNote(id)),
    file: join(monitorsDir(), 'red-main.json'),
    now: Date.now,
    log,
  }).start()
  return m
}

function resumeMonitors(ctx: Context, log: ReturnType<typeof logger>): void {
  const transcripts = transcriptReader(join(CLAUDE_DIR, 'projects'))
  const { tabs: hostTmux } = tmuxOf({ log, run, socket: JOBS_SOCKET })
  const host = createHost({ dir: JOBS_DIR, tmux: hostTmux, log })
  const resume = async (id: string, s: Watching): Promise<string> => {
    const plan = { cwd: s.cwd, name: s.title, argv: resumeArgv(id, s.monitors) }
    const again = async (): Promise<AgainResult> => {
      const err = await resume(id, s)
      return { isOk: !err, message: err || t('monitors.notes.resumed', { title: s.title }) }
    }
    return (await startInBackground({ spawn, claude: claudeBin(), host, log }, plan, s.cwd, { id, kind: BgWhatKind.Monitor, title: s.title, isAuto: true, again, fields: { resumed: true } })).err
  }
  const resumer = monitorResumer({
    agents: () => ctx.state()?.agents ?? null,
    login: loginId(join(RUN, 'login')),
    isOn: () => settings()['hub.restartStopped'],
    claim: jobId => void claimRestart(restartedDir(RUN), jobId),
    wasCutShort: (id, cwd) => wasCutShort(Object.values(transcripts.read({ sessionId: id, cwd }).monitors)),
    resume,
    note: (title, message, session) => void writeNote(title, message, { session, pane: '', pid: process.pid }),
    file: join(monitorsDir(), 'running.json'),
    now: Date.now,
    log,
  })
  setInterval(() => void resumer.step().catch(err => log.error('monitors not resumed', { err: errorMessage(err) })), POLL_TICK_MS).unref()
}

function watchMerges(ctx: Context, m: Monitors, log: ReturnType<typeof logger>): void {
  const svc = servicesOf(ctx)
  const call = forgeCall(jsonCall(run, 30_000))
  const merges = mergeWatch({ call, log, file: join(monitorsDir(), 'open-prs.json') })
  const cleanup = mergeCleanup({
    settings,
    git: gitSync,
    note: (title, message, session) => {
      const a = ctx.agent(session)
      writeNote(title, message, { session, pane: a?.pane?.pane ?? '', pid: a?.pid ?? process.pid })
    },
    log,
    agents: () => ctx.agents(),
    prsOf: ctx.workPrsOf,
    isOpeningPr: ctx.isOpeningPr,
    closable,
    close: a => svc.close(a, ''),
    babysitLive: (pr, session) => m.running().some(r => r.kind === MonitorKind.Pr && r.m.agent.id === session && r.m.state !== MonitorState.Ended && sameUrl(r.url) === sameUrl(pr.url)),
    file: join(monitorsDir(), 'merge-cleanup.json'),
    now: Date.now,
  })
  let seen: readonly HostResult[] | null = null
  let busy = false
  setInterval(() => {
    if (busy) return
    if (!wantsMerges(settings().automations)) {
      seen = null
      return
    }
    const hosts = m.data.hosts
    busy = true
    const step = async () => {
      if (hosts !== seen) {
        seen = hosts
        cleanup.open(hosts.flatMap(h => (h.ok ? h.prs.map(p => p.url) : [])))
        for (const ended of await merges.seen(hosts)) await cleanup.gone(ended)
        merges.save()
      }
      await cleanup.tick()
    }
    step()
      .catch(err => log.error('merge cleanup failed', { err: errorMessage(err) }))
      .finally(() => {
        busy = false
      })
  }, POLL_TICK_MS).unref()
}

function closeEnded(ctx: Context, m: Monitors, log: ReturnType<typeof logger>): void {
  const svc = servicesOf(ctx)
  const step = closeOverWatches({
    agents: () => ctx.agents(),
    hasProposal: a => readProposals().some(p => sessionOf(p, [a])),
    isWatched: (a, target) => {
      const pr = parsePrUrl(target)
      return pr !== null && lockHeld(`${prBase({ host: pr.host, project: pr.repo }, pr.number)}.${a.id}.lock`)
    },
    targetEnd: targetEnd({ hosts: () => m.data.hosts, call: forgeCall(jsonCall(run, 30_000)) }),
    closable,
    close: a => svc.close(a, ''),
    file: join(monitorsDir(), 'closed-monitors.json'),
    now: Date.now,
    log,
  })
  let busy = false
  setInterval(() => {
    if (busy) return
    busy = true
    step()
      .catch(err => log.error('ended monitors not closed', { err: errorMessage(err) }))
      .finally(() => {
        busy = false
      })
  }, POLL_TICK_MS).unref()
}

const hostView = (h: { forge: string; host: string; at: number; ms?: number; ok: boolean; me?: string; missed?: string[]; isPartial?: true; why?: unknown; err?: unknown; until?: number }) => ({
  forge: h.forge,
  host: h.host,
  at: h.at,
  isOk: h.ok,
  ...(h.me ? { me: h.me } : {}),
  ...(h.ms !== undefined ? { ms: h.ms } : {}),
  ...(h.missed?.length ? { missed: h.missed } : {}),
  ...(h.isPartial ? { isPartial: true } : {}),
  ...(h.ok ? {} : { why: h.why, err: h.err, ...(h.until ? { until: h.until } : {}) }),
})

function prsView(m: Monitors) {
  const watched = new Map(
    m
      .running()
      .filter(r => r.pr && r.m.state !== MonitorState.Ended && !r.standIn)
      .map(r => [sameUrl(r.pr!.url), r.key]),
  )
  const d = m.data
  const reviews = m.reviewStates()
  const v = settings()
  const hosts = inUse(d.hosts, v)
  const waits = (url: string, monitorKey: string | null): string | null => (!monitorKey ? (d.autoWaits.get(sameUrl(url)) ?? null) : null)
  return {
    hosts: hosts.map(hostView),
    counts: roleCounts(hosts, true),
    isRefreshing: d.refreshing,
    attach: { ...attachDefaults(v), models: [...MODEL_IDS], efforts: effortChoices() },
    prs: hosts.flatMap(h =>
      h.prs.map(({ gitlab: _, mark: _mark, ...pr }) => {
        const monitorKey = watched.get(sameUrl(pr.url)) ?? null
        return { ...pr, asked: pr.asked === true, monitorKey, clone: d.checkouts.get(repoKey(pr.host, pr.repo)) ?? null, autoStartWaits: waits(pr.url, monitorKey), reviewAgent: reviews.get(pr.url) ?? null }
      }),
    ),
  }
}

const scheduledRetries = () => readProposals().filter(p => p.status === ProposalStatus.Scheduled && p.kind === 'retry')
const retryOf = (retries: ReturnType<typeof scheduledRetries>, jobId: string): string | null => retries.find(p => String(p.job?.id ?? '') === jobId)?.id ?? null

function pipesView(m: Monitors, now = Date.now()) {
  const p = m.data.pipes
  const retries = scheduledRetries()
  const v = settings()
  const keepMs = keepMsOf(v['monitors.pipelines.keepMins'])
  const show = pipeFrom(v['monitors.pipelines.show'])
  const hosts = inUse(p.hosts, v).map(h => ({ ...h, pipes: h.pipes.map(pipe => ({ ...pipe, from: show.filter(f => pipe.from.includes(f)) })).filter(pipe => pipe.from.length) }))
  const pipelines = hosts.flatMap(h =>
    h.pipes
      .filter(pipe => !p.dismissed.has(pipeKey(pipe)))
      .map(pipe => ({
        ...pipe,
        key: pipeKey(pipe),
        broken: (pipe.broken ?? []).map(j => ({ ...j, isProduction: isProduction(j.name, j.stage), scheduled: retryOf(retries, j.id) })),
        ...(shownPipe(pipe, { skipped: p.skipped, keepMs, now }) ? {} : { isAged: true }),
        gates: pipe.gates.map(g => ({ ...g, key: gateKey(pipe, g), isProduction: isProduction(g.name, g.stage, g.env), ...(p.skipped[gateKey(pipe, g)] === gateSig(g) ? { isSkipped: true } : {}) })),
      })),
  )
  return {
    hosts: hosts.map(hostView),
    isRefreshing: p.refreshing,
    dismissed: [...p.dismissed],
    waiting: hosts.flatMap(h => h.pipes.filter(pipe => !p.dismissed.has(pipeKey(pipe)) && shownPipe(pipe, { skipped: p.skipped, keepMs, now }))).reduce((n, pipe) => n + shownGates(pipe, p.skipped).length, 0),
    pipelines,
  }
}

function runningView(m: Monitors) {
  return {
    monitors: m.running().map(r => ({
      key: r.key,
      agentId: r.m.agent.id,
      kind: r.kind,
      group: r.group,
      state: r.m.state,
      title: r.m.agent.title,
      target: r.target,
      url: r.url,
      forge: r.forge || null,
      startedAt: r.m.startedAt,
      lastEvent: r.m.event,
      ended: r.m.ended,
      waits: r.waits.map(p => p.id),
      handed: r.handed.map(p => p.id),
      standIn: r.standIn ?? null,
    })),
  }
}

function attachOptions(o: Record<string, unknown>): AttachOptions {
  const d = attachDefaults(settings())
  if (o.watch !== undefined && o.watch !== null && !isObj(o.watch)) throw invalid('watch', 'watch is an object')
  const watch = isObj(o.watch) ? o.watch : {}
  const watched = (k: 'pipeline' | 'comments' | 'rebase' | 'ping') => {
    const v = watch[k]
    if (v !== undefined && typeof v !== 'boolean') throw invalid(`watch.${k}`, `watch.${k} must be true or false`)
    return v ?? d.watch[k]
  }
  return {
    watch: { pipeline: watched('pipeline'), comments: watched('comments'), rebase: watched('rebase'), ping: watched('ping') },
    until: oneOf(o, 'until', UNTILS) ?? d.until,
    model: picked(o, 'model', MODEL_IDS) ?? d.model,
    effort: picked(o, 'effort', effortChoices()) ?? d.effort,
    brief: str(o, 'brief', { empty: true }) ?? '',
  }
}

function pipeOf(m: Monitors, key: string): Pipe {
  const pipe = m.data.pipes.hosts.flatMap(h => h.pipes).find(p => pipeKey(p) === key)
  if (!pipe) throw notFound(t('desktop.api.pipelineGone'))
  return pipe
}

async function fromForge<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (err) {
    if (isMissing(err)) throw notFound(t('desktop.api.jobGone'))
    throw new Problem(502, 'forge-failed', errorMessage(err))
  }
}

const moved = (job: string): Result => warn(t('desktop.api.jobMoved', { job }))

function gateOf(pipe: Pipe, key: string): Gate {
  const gate = pipe.gates.find(g => gateKey(pipe, g) === key)
  if (!gate) throw notFound(t('desktop.api.gateGone'))
  return gate
}

function jobsView(pipe: Pipe, { jobs, isLive }: PipeRead) {
  const retries = scheduledRetries()
  return {
    key: pipeKey(pipe),
    isLive,
    canCancel: isLive,
    canRetryAll: canRetryAll(pipe.forge, jobs, isLive),
    jobs: jobs.map(j => {
      const scheduled = retryOf(retries, j.id)
      return { ...j, can: scheduled ? null : canOf(pipe.forge, j, isLive), scheduled }
    }),
  }
}

export function monitorRoutes(ctx: Context, m: Monitors): Route[] {
  const log = logger('monitors')
  const watched = agentsPart(ctx, a => [a.id, a.title, a.state, a.stopped ?? false, a.monitors.map(x => [x.key, x.state, x.event?.at ?? 0, x.ended?.at ?? 0])])
  const proposals = () => filesVersion(file('approvals'), name => name.endsWith('.json'))
  ctx.resource('/v1/monitors', () => [watched(), proposals(), fileVersion(attachedFile()), m.data.hosts.map(h => [h.at, h.ok])])
  ctx.resource('/v1/prs', () => [m.data.refreshing, m.data.hosts.map(h => [h.at, h.ok]), m.data.checkouts.size, [...m.data.autoWaits], watched(), proposals(), fileVersion(settingsFile()), [...m.reviewStates()].map(([url, r]) => `${r.state} ${url}`)])
  ctx.resource('/v1/pipelines', () => {
    const p = m.data.pipes
    return [p.refreshing, p.rev, m.arePipesBehind(), p.hosts.map(h => [h.at, h.ok]), p.skipped, [...p.dismissed], proposals(), fileVersion(settingsFile()), Math.floor(Date.now() / 60_000)]
  })
  const jobNow = async (params: Record<string, string>): Promise<{ pipe: Pipe; job: PipeJob; isLive: boolean }> => {
    const pipe = pipeOf(m, params.pipelineKey)
    const { jobs, isLive } = await fromForge(() => m.jobsOf(pipe))
    const job = jobs.find(j => j.id === params.jobId)
    if (!job) throw notFound(t('desktop.api.jobGone'))
    return { pipe, job, isLive }
  }
  return [
    route('GET', '/v1/monitors', RouteScope.Read, () => ok(runningView(m))),
    route('POST', '/v1/monitors/{monitorKey}/stop', RouteScope.Act, async req => {
      const key = req.params.monitorKey
      const found = monitorsOf(ctx.agents()).find(x => x.key === key)
      if (!found) throw notFound(t('desktop.api.monitorGone'))
      const c = stopMonitorCheck(found)
      if (c.refuse !== undefined) return ok({ isOk: false, tone: 'info', message: c.refuse })
      const w = {
        agents: () => ctx.agents(),
        log: logger('monitors'),
        processes,
        kill: (pid: number, sig: NodeJS.Signals) => process.kill(pid, sig),
        markStopped,
      }
      return ok(actionBody(await stopMonitor(found, w)))
    }),

    route('GET', '/v1/prs', RouteScope.Read, async req => {
      if (flag(req.query, 'refresh')) await m.refresh()
      return ok(prsView(m))
    }),

    route('POST', '/v1/prs/refresh', RouteScope.Act, async req =>
      ctx.act(req, 'refresh prs', {}, async () => {
        await m.refresh()
        const bad = m.data.hosts.filter(h => !h.ok).length
        return { isOk: bad === 0, message: t('desktop.api.refreshed', { n: m.data.hosts.length, bad }) }
      }),
    ),

    route('POST', '/v1/monitors/pr', RouteScope.Spawn, async req => {
      const o = objectBody(await req.body())
      const urls = strings(o, 'prUrls')
      if (!urls?.length) throw invalid('prUrls', 'prUrls must name at least one PR')
      const options = attachOptions(o)
      const images = imagesOf(o) ?? []
      const all = m.data.hosts.flatMap(h => h.prs)
      const found = urls.map(u => {
        const pr = all.find(p => sameUrl(p.url) === sameUrl(u))
        if (!pr) throw notFound(t('desktop.api.prGone', { url: u }))
        return pr
      })
      const watching = new Set(prsView(m).prs.filter(p => p.monitorKey).map(p => sameUrl(p.url)))
      const prs = found.filter((pr, i) => found.findIndex(x => sameUrl(x.url) === sameUrl(pr.url)) === i && !watching.has(sameUrl(pr.url)))
      if (!prs.length) throw conflict('watched', t('monitors.notes.watchedAlready'))
      m.findClones()
      return ctx.act(req, 'start pr monitors', { n: prs.length }, async () => actionBody(await m.startPrs(prs, options, images)))
    }),

    route('GET', '/v1/pipelines', RouteScope.Read, async req => {
      if (flag(req.query, 'refresh')) await m.refreshPipes()
      else if (m.arePipesBehind()) void m.refreshPipes().catch(err => log.warn('pipelines not refreshed', { err: errorMessage(err) }))
      return ok(pipesView(m))
    }),

    route('POST', '/v1/monitors/pipeline', RouteScope.Spawn, async req => {
      const target = (str(objectBody(await req.body()), 'target', { required: true }) ?? '').trim()
      if (/[\x00-\x1f\x7f]/.test(target) || !parsePipeTarget(target)) throw invalid('target', t('monitors.pipes.notes.notATarget'))
      return ctx.act(req, 'watch pipeline', { target }, async () => actionBody(await m.watchPipe(target)))
    }),

    route('GET', '/v1/pipelines/{pipelineKey}/jobs', RouteScope.Read, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      const was = m.data.pipes.rev
      const read = await fromForge(() => m.jobsOf(pipe))
      if (m.data.pipes.rev !== was) ctx.publish()
      return ok(jobsView(pipe, read))
    }),

    route('GET', '/v1/pipelines/{pipelineKey}/jobs/{jobId}/log', RouteScope.Read, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      const { jobs } = await fromForge(() => m.lastJobsOf(pipe))
      const job = jobs.find(j => j.id === req.params.jobId)
      if (!job) throw notFound(t('desktop.api.jobGone'))
      return ok(await fromForge(() => m.jobLog(pipe, job)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/jobs/{jobId}/retry', RouteScope.Approve, async req => {
      const { pipe, job, isLive } = await jobNow(req.params)
      return ctx.act(req, 'retry job', { id: job.id, pipeline: pipeKey(pipe) }, async () => actionBody(RETRIES.has(canOf(pipe.forge, job, isLive)) ? await retryJob(sharedEngine(), pipe, job) : moved(job.name)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/jobs/{jobId}/cancel', RouteScope.Approve, async req => {
      const { pipe, job, isLive } = await jobNow(req.params)
      return ctx.act(req, 'cancel job', { id: job.id, pipeline: pipeKey(pipe) }, async () => actionBody(canOf(pipe.forge, job, isLive) === JobCan.Cancel ? await m.cancelJob(pipe, job) : moved(job.name)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/retry', RouteScope.Approve, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      const { jobs, isLive } = await fromForge(() => m.jobsOf(pipe))
      return ctx.act(req, 'retry pipeline', { id: pipeKey(pipe) }, async () => actionBody(canRetryAll(pipe.forge, jobs, isLive) ? await m.retryAll(pipe) : moved(pipe.prRef || pipe.ref)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/cancel', RouteScope.Approve, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      return ctx.act(req, 'cancel pipeline', { id: pipeKey(pipe) }, async () => actionBody(await m.cancelJob(pipe)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/gates/{gateKey}/run', RouteScope.Approve, async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      const gate = gateOf(pipe, req.params.gateKey)
      return ctx.act(req, 'run gate', { id: gateKey(pipe, gate) }, async () => actionBody(await m.runGate(pipe, gate)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/gates/{gateKey}/skip', RouteScope.Act, req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      m.skipGate(pipe, gateOf(pipe, req.params.gateKey))
      return none()
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/dismiss', RouteScope.Act, req => {
      m.dismiss(pipeKey(pipeOf(m, req.params.pipelineKey)), true)
      return none()
    }),

    route('DELETE', '/v1/pipelines/{pipelineKey}/dismiss', RouteScope.Act, req => {
      m.dismiss(req.params.pipelineKey, false)
      return none()
    }),
  ]
}
