import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { monitorsOf } from '../agents/board.ts'
import { markStopped } from '../agents/client.ts'
import { file } from '../core/contract.ts'
import { errorMessage, logger, warnOnce } from '../core/log.ts'
import { sharedEngine } from '../services/proposals/kinds.ts'
import { processes } from '../core/procfs.ts'
import { fileVersion, filesVersion } from '../core/versions.ts'
import { join } from 'node:path'
import { jsonCall } from '../core/forge.ts'
import { run, runSync } from '../core/proc.ts'
import { CLAUDE_DIR, RUN, claudeBin } from '../core/paths.ts'
import { claimRestart, restartedDir } from '../agents/respawn.ts'
import { findTranscript, transcriptReader } from '../agents/tail.ts'
import { attachedFile, monitorsDir } from '../services/monitors/attach.ts'
import { autoWatcher, forgeCall } from '../services/monitors/autowatch.ts'
import { inUse } from '../services/monitors/cache.ts'
import { readProposals } from '../agents/proposals.ts'
import type { Image } from '../core/images.ts'
import { imageList } from '../core/images.ts'
import { expandHome } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { type AttachOptions, UNTILS } from '../services/monitors/attach.ts'
import { type Monitors, monitors, monitorsWorld } from '../services/monitors/model.ts'
import { attachDefaults, effortChoices, logsDefaults } from '../services/monitors/options.ts'
import { MODEL_IDS } from '../settings/models.ts'
import { row } from '../settings/catalog.ts'
import { writeNote } from '../services/notes.ts'
import { closable } from '../services/agents.ts'
import { mergeCleanup, wantsMerges } from '../services/merge-cleanup.ts'
import { checkoutRemotes, prsOfAgent } from '../services/monitors/agent-prs.ts'
import { authorLine, authorOf } from '../services/monitors/links.ts'
import type { HostResult } from '../services/monitors/forge.ts'
import { mergeWatch } from '../services/monitors/merges.ts'
import type { AgainResult } from '../agents/holds.ts'
import { type Watching, loginId, monitorResumer, resumeArgv, wasCutShort } from '../services/monitors/resume.ts'
import { startInBackground } from '../services/launch.ts'
import { servicesOf } from './agents.ts'

const picked = <T extends string>(o: Record<string, unknown>, key: string, values: readonly T[]): T | undefined => (str(o, key) ? oneOf(o, key, values) : undefined)
const choicesOf = (key: 'monitors.logs.level' | 'monitors.logs.for'): string[] => row(key).choices.map(c => c.value)
const ENV_NAME = /^[\w.-]+$/
import { type Gate, type Pipe, gateKey, gateSig, keepMsOf, parsePipeTarget, pipeKey, shownGates, shownPipe } from '../services/monitors/pipelines.ts'
import { repoKey } from '../services/monitors/checkout.ts'
import { roleCounts, sameUrl } from '../services/monitors/rows.ts'
import { LOCAL, SOURCES, type Source } from '../services/monitors/sources.ts'
import { stopMonitor, stopMonitorCheck } from '../services/monitors/stop.ts'
import { load as settings, settingsFile } from '../settings/settings.ts'
import { type Context, actionBody } from './context.ts'
import { agentsPart } from './context.ts'
import { type Route, conflict, invalid, isObj, none, notFound, objectBody, ok, oneOf, route, str, strings } from './http.ts'


const POLL_TICK_MS = 5000

export function openMonitors(ctx: Context): Monitors {
  const projects = join(CLAUDE_DIR, 'projects')
  const authorLineOf = (url: string): string => {
    const a = authorOf(url, ctx.agents(), ctx.listedPrsOf)
    return a ? authorLine(a, findTranscript(projects, { sessionId: a.id, cwd: a.cwd })) : ''
  }
  const m = monitors(monitorsWorld(), () => ctx.agents(), readProposals, authorLineOf)
  m.findClones()
  ctx.prsFrom(() => m.data.hosts)
  const log = logger('monitors')
  setInterval(() => {
    try {
      m.poll()
    } catch (err) {
      warnOnce(log, 'prs poll failed', err)
    }
  }, POLL_TICK_MS).unref()
  sharedEngine().onSettled((p, status) => {
    const forge = p.pr?.forge === 'github' ? 'gh' : p.pr?.forge === 'gitlab' ? 'gl' : null
    if (p.kind !== 'open' || status !== 'done' || !forge) return
    log.info('prs read after open', { id: p.id, forge })
    void m.refreshForge(forge).catch(err => log.warn('prs not read after open', { id: p.id, forge, err: errorMessage(err) }))
  })
  watchMerges(ctx, m, log)
  resumeMonitors(ctx, log)
  autoWatcher({
    settings,
    hosts: () => m.data.hosts,
    refreshPrs: m.refreshPrs,
    running: m.running,
    checkouts: () => m.data.checkouts,
    call: forgeCall(jsonCall(run, 30_000)),
    watch: url => m.watchPipe(url, { auto: true }),
    file: join(monitorsDir(), 'autowatch.json'),
    now: Date.now,
    log,
  }).start()
  return m
}

function resumeMonitors(ctx: Context, log: ReturnType<typeof logger>): void {
  const transcripts = transcriptReader(join(CLAUDE_DIR, 'projects'))
  const resume = async (id: string, s: Watching): Promise<string> => {
    const plan = { cwd: s.cwd, name: s.title, argv: resumeArgv(id, s.monitors) }
    const again = async (): Promise<AgainResult> => {
      const err = await resume(id, s)
      return { isOk: !err, message: err || t('monitors.notes.resumed', { title: s.title }) }
    }
    return (await startInBackground({ spawn, claude: claudeBin(), log }, plan, s.cwd, { id, kind: 'monitor', title: s.title, isAuto: true, again, fields: { resumed: true } })).err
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

const GIT_MS = 30_000

function watchMerges(ctx: Context, m: Monitors, log: ReturnType<typeof logger>): void {
  const svc = servicesOf(ctx)
  const remotes = checkoutRemotes()
  const call = forgeCall(jsonCall(run, 30_000))
  const merges = mergeWatch({ call, log, file: join(monitorsDir(), 'open-prs.json') })
  const cleanup = mergeCleanup({
    settings,
    git: args => runSync(['git', ...args], { timeout: GIT_MS }),
    note: (title, message, session) => {
      const a = ctx.agent(session)
      writeNote(title, message, { session, pane: a?.pane?.pane ?? '', pid: a?.pid ?? process.pid })
    },
    log,
    agents: () => ctx.agents(),
    prsOf: a => prsOfAgent(a, m.data.hosts, remotes),
    closable,
    close: a => svc.close(a, ''),
    babysitLive: (pr, session) => m.running().some(r => r.kind === 'pr' && r.m.agent.id === session && r.m.state !== 'ended' && sameUrl(r.url) === sameUrl(pr.url)),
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

const hostView = (h: { forge: string; host: string; at: number; ms?: number; ok: boolean; me?: string; missed?: string[]; why?: unknown; err?: unknown; until?: number }) => ({
  forge: h.forge,
  host: h.host,
  at: h.at,
  isOk: h.ok,
  ...(h.me ? { me: h.me } : {}),
  ...(h.ms !== undefined ? { ms: h.ms } : {}),
  ...(h.missed?.length ? { missed: h.missed } : {}),
  ...(h.ok ? {} : { why: h.why, err: h.err, ...(h.until ? { until: h.until } : {}) }),
})

export function prsView(m: Monitors) {
  const watched = new Map(
    m
      .running()
      .filter(r => r.pr && r.m.state !== 'ended' && !r.standIn)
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

export function pipesView(m: Monitors, now = Date.now()) {
  const p = m.data.pipes
  const v = settings()
  const keepMs = keepMsOf(v['monitors.pipelines.keepMins'])
  const hosts = inUse(p.hosts, v)
  const pipelines = hosts.flatMap(h =>
    h.pipes
      .filter(pipe => !p.dismissed.has(pipeKey(pipe)))
      .map(pipe => ({
        ...pipe,
        key: pipeKey(pipe),
        ...(shownPipe(pipe, { skipped: p.skipped, keepMs, now }) ? {} : { isAged: true }),
        gates: pipe.gates.map(g => ({ ...g, key: gateKey(pipe, g), ...(p.skipped[gateKey(pipe, g)] === gateSig(g) ? { isSkipped: true } : {}) })),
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

export function runningView(m: Monitors) {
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
  const watch = isObj(o.watch) ? o.watch : {}
  const flag = (k: 'pipeline' | 'comments' | 'rebase' | 'ping') => {
    const v = watch[k]
    if (v !== undefined && typeof v !== 'boolean') throw invalid(`watch.${k}`, `watch.${k} must be true or false`)
    return v ?? d.watch[k]
  }
  return {
    watch: { pipeline: flag('pipeline'), comments: flag('comments'), rebase: flag('rebase'), ping: flag('ping') },
    until: oneOf(o, 'until', UNTILS) ?? d.until,
    model: picked(o, 'model', MODEL_IDS) ?? d.model,
    effort: picked(o, 'effort', effortChoices()) ?? d.effort,
    brief: str(o, 'brief', { empty: true }) ?? '',
  }
}

const images = (o: Record<string, unknown>): Image[] => (Array.isArray(o.images) ? (imageList(o.images) as Image[]) : [])

function pipeOf(m: Monitors, key: string): Pipe {
  const pipe = m.data.pipes.hosts.flatMap(h => h.pipes).find(p => pipeKey(p) === key)
  if (!pipe) throw notFound(t('desktop.api.pipelineGone'))
  return pipe
}

function gateOf(pipe: Pipe, key: string): Gate {
  const gate = pipe.gates.find(g => gateKey(pipe, g) === key)
  if (!gate) throw notFound(t('desktop.api.gateGone'))
  return gate
}

export function monitorRoutes(ctx: Context, m: Monitors): Route[] {
  const watched = agentsPart(ctx, a => [a.id, a.title, a.state, a.stopped ?? false, a.monitors.map(x => [x.key, x.state, x.event?.at ?? 0, x.ended?.at ?? 0])])
  const proposals = () => filesVersion(file('approvals'), name => name.endsWith('.json'))
  ctx.resource('/v1/monitors', () => [watched(), proposals(), fileVersion(attachedFile()), m.data.hosts.map(h => [h.at, h.ok])])
  ctx.resource('/v1/logs/sources', () => fileVersion(settingsFile()))
  ctx.resource('/v1/prs', () => [m.data.refreshing, m.data.hosts.map(h => [h.at, h.ok]), m.data.checkouts.size, [...m.data.autoWaits], watched(), proposals(), fileVersion(settingsFile()), [...m.reviewStates()].map(([url, r]) => `${r.state} ${url}`)])
  ctx.resource('/v1/pipelines', () => {
    const p = m.data.pipes
    return [p.refreshing, p.hosts.map(h => [h.at, h.ok]), p.skipped, [...p.dismissed], fileVersion(settingsFile()), Math.floor(Date.now() / 60_000)]
  })
  return [
    route('GET', '/v1/monitors', 'read', () => ok(runningView(m))),
    route('POST', '/v1/monitors/{monitorKey}/stop', 'act', async req => {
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

    route('GET', '/v1/prs', 'read', async req => {
      if (req.query.get('refresh') === 'true') await m.refresh()
      return ok(prsView(m))
    }),

    route('POST', '/v1/prs/refresh', 'act', async req =>
      ctx.act(req, 'refresh prs', {}, async () => {
        await m.refresh()
        const bad = m.data.hosts.filter(h => !h.ok).length
        return { isOk: bad === 0, message: t('desktop.api.refreshed', { n: m.data.hosts.length, bad }) }
      }),
    ),

    route('POST', '/v1/monitors/pr', 'spawn', async req => {
      const o = objectBody(await req.body())
      const urls = strings(o, 'prUrls')
      if (!urls?.length) throw invalid('prUrls', 'prUrls must name at least one PR')
      const all = m.data.hosts.flatMap(h => h.prs)
      const found = urls.map(u => {
        const pr = all.find(p => sameUrl(p.url) === sameUrl(u))
        if (!pr) throw notFound(t('desktop.api.prGone', { url: u }))
        return pr
      })
      const watching = new Set(prsView(m).prs.filter(p => p.monitorKey).map(p => sameUrl(p.url)))
      const prs = found.filter((pr, i) => found.findIndex(x => sameUrl(x.url) === sameUrl(pr.url)) === i && !watching.has(sameUrl(pr.url)))
      if (!prs.length) throw conflict('watched', t('monitors.notes.watchedAlready'))
      const options = attachOptions(o)
      m.findClones()
      return ctx.act(req, 'start pr monitors', { n: prs.length }, async () => actionBody(await m.startPrs(prs, options, images(o))))
    }),

    route('GET', '/v1/pipelines', 'read', async req => {
      if (req.query.get('refresh') === 'true') await m.refreshPipes()
      return ok(pipesView(m))
    }),

    route('POST', '/v1/monitors/pipeline', 'spawn', async req => {
      const target = (str(objectBody(await req.body()), 'target', { required: true }) ?? '').trim()
      if (/[\x00-\x1f\x7f]/.test(target) || !parsePipeTarget(target)) throw invalid('target', t('monitors.pipes.notes.notATarget'))
      return ctx.act(req, 'watch pipeline', { target }, async () => actionBody(await m.watchPipe(target)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/gates/{gateKey}/run', 'approve', async req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      const gate = gateOf(pipe, req.params.gateKey)
      return ctx.act(req, 'run gate', { id: gateKey(pipe, gate) }, async () => actionBody(await m.runGate(pipe, gate)))
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/gates/{gateKey}/skip', 'act', req => {
      const pipe = pipeOf(m, req.params.pipelineKey)
      m.skipGate(pipe, gateOf(pipe, req.params.gateKey))
      return none()
    }),

    route('POST', '/v1/pipelines/{pipelineKey}/dismiss', 'act', req => {
      m.dismiss(pipeKey(pipeOf(m, req.params.pipelineKey)), true)
      return none()
    }),

    route('DELETE', '/v1/pipelines/{pipelineKey}/dismiss', 'act', req => {
      m.dismiss(req.params.pipelineKey, false)
      return none()
    }),

    route('GET', '/v1/logs/sources', 'read', req => {
      const folder = expandHome(req.query.get('folder') ?? '')
      const blocked: Record<string, string> = { ...m.sources(folder) }
      const o = logsDefaults(settings())
      return ok({
        folder,
        sources: SOURCES.map(id => ({ id, isAvailable: !(id in blocked), blockedBy: blocked[id] ?? null })),
        envs: o.envs,
        levels: o.levels,
        fors: o.fors,
        models: [...o.models],
        efforts: o.efforts,
        defaults: { level: o.level, for: o.for, model: o.model, effort: o.effort },
      })
    }),

    route('POST', '/v1/monitors/logs', 'spawn', async req => {
      const o = objectBody(await req.body())
      const d = logsDefaults(settings())
      const env = str(o, 'env', { required: true }) ?? ''
      if (!ENV_NAME.test(env)) throw invalid('env', 'env is one word: letters, digits, dots, dashes')
      const source = oneOf(o, 'source', SOURCES, true) as Source
      if ((env === LOCAL) !== (source === 'docker')) throw invalid('source', `${source} can't read the ${env} environment`)
      const spec = {
        env,
        source,
        folder: expandHome(str(o, 'folder', { required: true }) ?? ''),
        level: picked(o, 'level', choicesOf('monitors.logs.level')) ?? d.level,
        for: picked(o, 'for', choicesOf('monitors.logs.for')) ?? d.for,
        watchFor: str(o, 'watchFor', { empty: true }) ?? '',
        model: picked(o, 'model', MODEL_IDS) ?? d.model,
        effort: picked(o, 'effort', effortChoices()) ?? d.effort,
        images: images(o),
      }
      if (!isFolder(spec.folder)) throw invalid('folder', t('newAgent.noFolder', { path: spec.folder }))
      return ctx.act(req, 'start log watcher', { env: spec.env, source: spec.source }, async () => actionBody(await m.startLogs(spec)))
    }),
  ]
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}
