import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Agent } from '../../agents/classify.ts'
import { type BgSpawn, type MonitorSpec, launch } from '../../agents/launch.ts'
import type { Proposal } from '../../agents/proposals.ts'
import { pluginInstalled, pluginMissing } from '../../core/hub-skills.ts'
import { type ForgeId, keepsData } from '../../core/forge.ts'
import type { Image } from '../../core/images.ts'
import { type Fields, errorMessage, logger } from '../../core/log.ts'
import { claudeBin, expandHome } from '../../core/paths.ts'
import { type Runner, run } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import type { Settings } from '../../settings/catalog.ts'
import { savedRecents } from '../../settings/prefs.ts'
import { defaultFolder, load as loadSettings } from '../../settings/settings.ts'
import type { Again } from '../../agents/holds.ts'
import { startInBackground } from '../launch.ts'
import { type Result, bad, ok, warn } from '../result.ts'
import { type AttachOptions, type Attached, BRIEF_LABEL, attachLine, attachedFile, monitorsDir, readAttached, recordAttached } from './attach.ts'
import { isDue, openers } from './autostart.ts'
import { projectsOf } from './autowatch.ts'
import { configuredHosts, inUse, pipeQueries, readCache, writeCache } from './cache.ts'
import { findCheckouts, repoKey } from './checkout.ts'
import { type ForgeClient, type HostResult, type Pr, forgeClient } from './forge.ts'
import type { Watching } from './watching.ts'
import { type LogsSpec, WATCH_FOR_LABEL, logsLines, logsName } from './logs.ts'
import { MOST_STARTS, type ReviewState, reviewAgents, reviewAgentsFile } from './review-agents.ts'
import { type Gate, type Pipe, type PipeHost, type PipelinesClient, gateKey, gateSig, keptDismissed, keptSkips, parsePipeTarget, pipelinesClient, targetLabel } from './pipelines.ts'
import { attachDefaults } from './options.ts'
import { type RunRow, refLabel, runRows, sameUrl } from './rows.ts'
import { type Blocked, blockedSources, kubeconfigs } from './sources.ts'

const log = logger('monitors')

export const AUTO_LINE = 'Started: automatically, on a pipeline you triggered'

export type MonitorsWorld = {
  forge: ForgeClient
  pipelines: PipelinesClient
  sources: (folder: string) => Blocked
  spawn: BgSpawn
  settings: () => Settings
  claude: () => string
  plugin: () => boolean
  cacheFile: string
  attachedFile: string
  reviewAgentsFile: string
  run: Runner
  known: () => string[]
  home: string
  now: () => number
}

export const monitorsWorld = (runner: Runner = run): MonitorsWorld => ({
  forge: forgeClient({ run: runner, log }),
  pipelines: pipelinesClient({ run: runner, log }),
  sources: folder =>
    blockedSources({
      path: process.env.PATH,
      kubeconfigs: kubeconfigs(loadSettings()['monitors.logs.kubeconfig'], process.env.KUBECONFIG, homedir()),
      claudeJson: join(process.env.CLAUDE_CONFIG_DIR || homedir(), '.claude.json'),
      folder,
    }),
  spawn,
  settings: loadSettings,
  claude: () => claudeBin(),
  plugin: pluginInstalled,
  cacheFile: join(monitorsDir(), 'cache.json'),
  attachedFile: attachedFile(),
  reviewAgentsFile: reviewAgentsFile(),
  run: runner,
  known: () => savedRecents(),
  home: homedir(),
  now: Date.now,
})

export type MonitorsData = {
  hosts: HostResult[]
  refreshing: boolean
  pipes: { hosts: PipeHost[]; skipped: Record<string, string>; dismissed: Set<string>; refreshing: boolean }
  attached: Attached
  checkouts: Map<string, string>
  autoWaits: Map<string, string>
}

export type Monitors = {
  data: MonitorsData
  running: () => RunRow[]
  findClones: () => void
  refresh: () => Promise<void>
  refreshPrs: () => Promise<void>
  refreshPipes: () => Promise<void>
  refreshForge: (forge: ForgeId) => Promise<void>
  poll: () => void
  startPrs: (prs: readonly Pr[], o: AttachOptions, images?: readonly Image[]) => Promise<Result>
  watchPipe: (target: string, o?: { auto?: boolean }) => Promise<Result>
  runGate: (pipe: Pipe, gate: Gate) => Promise<Result>
  startLogs: (spec: LogsSpec) => Promise<Result>
  skipGate: (pipe: Pipe, gate: Gate) => void
  dismiss: (pipeKey: string, on: boolean) => void
  sources: (folder: string) => Blocked
  reviewStates: () => Map<string, ReviewState>
}

const sameHost = (a: { forge: string; host: string }, b: { forge: string; host: string }): boolean => a.forge === b.forge && a.host === b.host

const FORGES: readonly ForgeId[] = ['gh', 'gl']
const MOST_RUNNING = 20
const POLL_KEY = { gh: 'monitors.githubPoll', gl: 'monitors.gitlabPoll' } as const

function serial(work: () => Promise<void>): () => Promise<void> {
  let now: Promise<void> | null = null
  let next: Promise<void> | null = null
  const go = (): Promise<void> => {
    if (!now) {
      now = work().finally(() => {
        now = null
      })
      return now
    }
    next ??= now.then(
      () => {},
      () => {},
    ).then(() => {
      next = null
      return go()
    })
    return next
  }
  return go
}

export function monitors(w: MonitorsWorld, agents: () => readonly Agent[], proposals: () => readonly Proposal[], authorLineOf: (url: string) => string = () => ''): Monitors {
  const cached = readCache(w.cacheFile)
  const d: MonitorsData = {
    hosts: inUse(cached.prs, w.settings()),
    refreshing: false,
    pipes: {
      hosts: inUse(cached.pipes.hosts, w.settings()),
      skipped: cached.pipes.skipped,
      dismissed: new Set(cached.pipes.dismissed),
      refreshing: false,
    },
    attached: readAttached(w.attachedFile, log),
    checkouts: new Map(),
    autoWaits: new Map(),
  }
  const starting = new Set<string>()
  const save = () => writeCache(w.cacheFile, d)
  const running = (): RunRow[] => runRows([...agents()], d.hosts, '', [...proposals()])

  function findClones(): void {
    const ms = w.now()
    d.checkouts = findCheckouts([...w.known(), ...agents().map(a => a.cwd)], w.home)
    log.debug('clones found', { ms: w.now() - ms, n: d.checkouts.size })
  }

  const fetchPipes = async (): Promise<void> => {
    const p = d.pipes
    const queries = pipeQueries(w.settings(), d.hosts, running(), w.settings()['monitors.pipelines.fromPrs']).filter(q => !paused(d.hosts.find(h => sameHost(h, q))))
    p.refreshing = true
    const started = w.now()
    try {
      const fetched = await Promise.all(queries.map(q => w.pipelines.fetch(q, p.hosts.find(h => sameHost(h, q)))))
      const down: PipeHost[] = d.hosts
        .filter(h => !h.ok && !queries.some(q => sameHost(q, h)))
        .map(h => {
          const had = p.hosts.find(x => sameHost(x, h))
          const why = h.ok ? 'failed' : h.why
          return { forge: h.forge, host: h.host, at: had?.at ?? 0, ms: 0, pipes: keepsData(why) ? (had?.pipes ?? []) : [], ok: false, why, err: h.ok ? '' : h.err } satisfies PipeHost
        })
      const results = [...fetched, ...down]
      p.hosts = results
      p.skipped = keptSkips(results, p.skipped)
      p.dismissed = keptDismissed(results, p.dismissed)
      save()
      log.debug('pipelines refreshed', { ms: w.now() - started, hosts: results.length, ok: results.filter(r => r.ok).length })
    } finally {
      p.refreshing = false
    }
  }
  const refreshPipes = serial(fetchPipes)

  const paused = (h: HostResult | undefined): boolean => !!h && !h.ok && h.why === 'limited' && (h.until ?? 0) > w.now()
  const lastRead: Record<ForgeId, number> = { gh: w.now(), gl: w.now() }
  const reading = new Set<ForgeId>()

  const watching = (h: { forge: ForgeId; host: string }): Watching | undefined => {
    const v = w.settings()
    const who = openers(v.automations, h.forge)
    if (!who.authors.length && !who.isAnyone) return undefined
    return { ...who, repos: projectsOf(h.forge, h.host, v['monitors.pipelines.projects'], d.hosts, d.checkouts.keys()) }
  }

  const fetchPrs = async (forge: ForgeId): Promise<void> => {
    const hosts = configuredHosts(w.settings()).filter(h => h.forge === forge)
    lastRead[forge] = w.now()
    reading.add(forge)
    d.refreshing = true
    const started = w.now()
    try {
      const results = await Promise.all(
        hosts.map(h => {
          const had = d.hosts.find(x => sameHost(x, h))
          if (had && paused(had)) {
            log.debug('prs read skipped', { forge: h.forge, id: h.host, why: 'limited' })
            return had
          }
          return w.forge.fetch(h.forge, h.host, had, watching(h))
        }),
      )
      d.hosts = configuredHosts(w.settings()).flatMap(h => results.find(r => sameHost(r, h)) ?? d.hosts.filter(x => sameHost(x, h)))
      save()
      log.debug('prs refreshed', { forge, ms: w.now() - started, hosts: results.length, ok: results.filter(r => r.ok).length })
    } finally {
      reading.delete(forge)
      d.refreshing = reading.size > 0
    }
  }
  const prsOf: Record<ForgeId, () => Promise<void>> = { gh: serial(() => fetchPrs('gh')), gl: serial(() => fetchPrs('gl')) }
  const refreshPrs = async (forges: readonly ForgeId[] = FORGES): Promise<void> => {
    findClones()
    await Promise.all(forges.map(f => prsOf[f]()))
  }

  const reviews = reviewAgents({
    run: w.run,
    start: async (spec, id, again) => {
      if (!w.plugin()) return { err: pluginMissing(), jobId: '' }
      const r = await startInBackground({ spawn: w.spawn, claude: w.claude(), log, now: w.now }, launch(spec), spec.cwd, {
        id,
        kind: 'agent',
        title: spec.name,
        isAuto: true,
        again,
        fields: { skill: spec.role, model: spec.model, effort: spec.effort, readOnly: !!spec.readOnly },
      })
      return { err: r.err, jobId: r.jobId }
    },
    settings: w.settings,
    file: w.reviewAgentsFile,
    now: w.now,
    log,
  })

  async function spawnMonitor(spec: MonitorSpec, id: string, o: { title: string; isAuto?: boolean; again: Again; fields?: Fields }): Promise<string> {
    if (!w.plugin()) {
      log.error('monitor not started', { id, skill: spec.skill, err: 'plugin missing' })
      return pluginMissing()
    }
    const what = { id, kind: 'monitor' as const, title: o.title, isAuto: o.isAuto, again: o.again, fields: { skill: spec.skill, model: spec.model, effort: spec.effort, ...o.fields } }
    return (await startInBackground({ spawn: w.spawn, claude: w.claude(), log, now: w.now }, launch(spec), spec.cwd, what)).err
  }

  async function once(key: string, start: () => Promise<Result>): Promise<Result> {
    if (starting.has(key)) {
      log.debug('monitor already starting', { id: key })
      return { isOk: true, tone: 'info', message: t('monitors.notes.starting', { n: 1 }) }
    }
    starting.add(key)
    try {
      return await start()
    } finally {
      starting.delete(key)
    }
  }

  function startPr(pr: Pr, o: AttachOptions, images: readonly Image[], auto: boolean): Promise<string> {
    const cwd = d.checkouts.get(repoKey(pr.host, pr.repo))
    if (!cwd) return Promise.resolve(t('monitors.notes.noCheckout', { repo: pr.repo }))
    const v = w.settings()
    const author = authorLineOf(pr.url)
    return spawnMonitor(
      {
        kind: 'monitor',
        skill: 'pr',
        target: pr.url,
        cwd,
        model: o.model,
        effort: o.effort,
        mode: v['newAgent.pr.mode'],
        extra: attachLine(o),
        ...(author ? { lines: [author] } : {}),
        ...(images.length ? { images: [...images] } : {}),
        typed: { label: BRIEF_LABEL, text: o.brief },
      },
      pr.url,
      {
        title: t('monitors.notes.watchTitle', { what: refLabel(pr.forge, pr.repo, pr.number) }),
        isAuto: auto,
        again: () => startPrs([pr], o, images, auto),
        fields: { until: o.until, ...(auto ? { auto: true } : {}) },
      },
    )
  }

  type Launched = { started: Pr[]; failed: { pr: Pr; err: string }[]; busy: number }

  async function launchPrs(all: readonly Pr[], o: AttachOptions, images: readonly Image[], auto: boolean): Promise<Launched> {
    const prs = all.filter(pr => !starting.has(pr.url))
    const out: Launched = { started: [], failed: [], busy: all.length - prs.length }
    for (const pr of prs) starting.add(pr.url)
    try {
      for (const pr of prs) {
        const err = await startPr(pr, o, images, auto)
        if (err) out.failed.push({ pr, err })
        else out.started.push(pr)
      }
      if (out.started.length) {
        try {
          d.attached = recordAttached(
            out.started.map(p => p.url),
            o,
            w.now(),
            w.attachedFile,
          )
        } catch (err) {
          log.warn('attach records not written', { path: w.attachedFile, err: errorMessage(err) })
        }
      }
      return out
    } finally {
      for (const pr of prs) starting.delete(pr.url)
    }
  }

  async function startPrs(all: readonly Pr[], o: AttachOptions, images: readonly Image[] = [], auto = false): Promise<Result> {
    const { started, failed, busy } = await launchPrs(all, o, images, auto)
    if (busy === all.length) return { isOk: true, tone: 'info', message: t('monitors.notes.starting', { n: all.length }) }
    const refs = started.map(p => `${p.forge === 'gh' ? '#' : '!'}${p.number}`).join(', ')
    const said = started.length ? t('monitors.notes.started', { n: started.length, refs }) : ''
    if (!failed.length) return ok(said)
    const what = failed.map(f => `${refLabel(f.pr.forge, f.pr.repo, f.pr.number)}: ${f.err}`).join('; ')
    return { ...bad([said, t('monitors.notes.startFailed', { what })].filter(Boolean).join(' · ')), isOk: started.length > 0 }
  }

  const failedAt = new Map<string, number>()

  async function autoStartPrs(): Promise<void> {
    const v = w.settings()
    const live = running().filter(r => r.kind === 'pr' && !r.standIn && r.group !== 'ended').length
    const had = new Set([
      ...running()
        .filter(r => r.pr && !r.standIn)
        .map(r => sameUrl(r.pr!.url)),
      ...Object.keys(d.attached).map(sameUrl),
    ])
    const due = inUse(d.hosts, v)
      .flatMap(h => h.prs)
      .filter(pr => isDue(pr, v.automations, 'monitor', w.now()) && !had.has(sameUrl(pr.url)))
    const waits = new Map<string, string>()
    if (due.length) {
      log.debug('monitors auto-starting', { n: due.length })
      const hasClone = (pr: Pr): boolean => d.checkouts.has(repoKey(pr.host, pr.repo))
      const ready = due.filter(hasClone).sort((a, b) => (failedAt.get(a.url) ?? 0) - (failedAt.get(b.url) ?? 0))
      const now = [...ready.slice(0, Math.max(0, Math.min(MOST_STARTS, MOST_RUNNING - live))), ...due.filter(pr => !hasClone(pr))]
      if (live >= MOST_RUNNING) for (const pr of ready) waits.set(sameUrl(pr.url), t('monitors.notes.enoughRunning', { n: MOST_RUNNING }))
      const { failed } = await launchPrs(now, { ...attachDefaults(v), brief: '' }, [], true)
      for (const f of failed) {
        waits.set(sameUrl(f.pr.url), f.err)
        failedAt.set(f.pr.url, w.now())
      }
    }
    d.autoWaits = waits
  }
  const autoStart = serial(autoStartPrs)

  async function refreshForge(forge: ForgeId): Promise<void> {
    await refreshPrs([forge])
    await autoStart().catch(err => log.error('monitors not auto-started', { err: errorMessage(err) }))
  }

  const polling = new Set<ForgeId>()
  function poll(): void {
    const v = w.settings()
    const on = configuredHosts(v)
    for (const forge of FORGES) {
      if (polling.has(forge) || !on.some(h => h.forge === forge) || w.now() - lastRead[forge] < v[POLL_KEY[forge]] * 1000) continue
      polling.add(forge)
      log.debug('prs polled', { forge })
      void refreshForge(forge)
        .catch(err => log.warn('prs not polled', { forge, err: errorMessage(err) }))
        .finally(() => polling.delete(forge))
    }
  }

  function cloneOf(target: string): string {
    const pt = parsePipeTarget(target)
    if (!pt) return ''
    const project = `/${pt.project.toLowerCase()}`
    const hit = [...d.checkouts.entries()].find(([k]) => k.endsWith(project) && (!pt.host || k.startsWith(`${pt.host}/`)))
    return hit?.[1] ?? ''
  }

  const watchPipe = (target: string, o: { auto?: boolean } = {}): Promise<Result> =>
    once(`pipe:${target}`, async () => {
      if (!cloneOf(target)) findClones()
      const v = w.settings()
      const pt = parsePipeTarget(target)
      const label = pt ? targetLabel(pt) : target
      const err = await spawnMonitor(
        {
          kind: 'monitor',
          skill: 'pr',
          target,
          lines: ['Until: finished', ...(o.auto ? [AUTO_LINE] : [])],
          cwd: cloneOf(target) || defaultFolder(v),
          model: v['monitors.pipelines.model'],
          effort: v['monitors.pipelines.effort'],
          mode: 'auto',
        },
        target,
        { title: t('monitors.notes.watchTitle', { what: label }), isAuto: o.auto, again: () => watchPipe(target, o) },
      )
      return err ? bad(t('monitors.pipes.notes.watchFailed', { target: label, err })) : ok(t('monitors.pipes.notes.watching', { target: label }))
    })

  async function runGate(pipe: Pipe, gate: Gate): Promise<Result> {
    const words = { job: gate.name, ref: pipe.pr ? pipe.prRef : pipe.ref }
    const r = await w.pipelines.run(pipe, gate)
    await refreshPipes().catch(err => log.warn('pipelines not refreshed', { err: errorMessage(err) }))
    if (r.ok) return ok(t(gate.kind === 'deployment' ? 'monitors.pipes.notes.approved' : 'monitors.pipes.notes.ran', { ...words, env: gate.env }))
    if (r.why === 'changed') return warn(t('monitors.pipes.notes.changed', { ...words, why: r.err }))
    return bad(t('monitors.pipes.notes.failed', { ...words, err: r.err }))
  }

  const startLogs = (spec: LogsSpec): Promise<Result> =>
    once(`logs:${logsName(spec.env)}`, async () => {
      const v = w.settings()
      const err = await spawnMonitor(
        {
          kind: 'monitor',
          skill: 'logs',
          target: '',
          lines: logsLines({ ...spec, kubeconfig: expandHome(v['monitors.logs.kubeconfig'] ?? '') }),
          ...(spec.images?.length ? { images: spec.images } : {}),
          typed: { label: WATCH_FOR_LABEL, text: spec.watchFor },
          name: logsName(spec.env),
          cwd: spec.folder,
          model: spec.model,
          effort: spec.effort,
          mode: v['newAgent.logs.mode'],
        },
        spec.env,
        {
          title: t('monitors.notes.logsTitle', { env: spec.env }),
          again: () => startLogs(spec),
          fields: { path: spec.folder, source: spec.source, level: spec.level, for: spec.for },
        },
      )
      return err ? bad(t('monitors.logs.notes.startFailed', { env: spec.env, err })) : ok(t('monitors.logs.notes.started', { env: spec.env }))
    })

  return {
    data: d,
    running,
    findClones,
    refresh: async () => {
      await refreshPrs()
      await autoStart().catch(err => log.error('monitors not auto-started', { err: errorMessage(err) }))
      void reviews.check(d.hosts, d.checkouts).catch(err => log.error('review agents not checked', { err: errorMessage(err) }))
      await refreshPipes()
    },
    refreshPrs,
    refreshPipes,
    refreshForge,
    poll,
    startPrs,
    watchPipe,
    runGate,
    startLogs,
    skipGate: (pipe, gate) => {
      d.pipes.skipped[gateKey(pipe, gate)] = gateSig(gate)
      save()
    },
    dismiss: (key, on) => {
      if (on) d.pipes.dismissed.add(key)
      else d.pipes.dismissed.delete(key)
      save()
    },
    sources: folder => w.sources(folder),
    reviewStates: () => reviews.states(),
  }
}
