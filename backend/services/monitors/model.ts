import type { Agent } from '../../agents/classify.ts'
import { MonitorId, type MonitorSpec, launch } from '../../agents/launch.ts'
import type { Proposal } from '../../agents/proposals.ts'
import { pluginMissing } from '../../core/hub-skills.ts'
import { ForgeId, Why, isUnanswered, keepsData } from '../../core/forge.ts'
import type { Image } from '../../core/images.ts'
import { type Fields, errorMessage, logger } from '../../core/log.ts'
import { prRef, sameUrl } from '../../core/pr-label.ts'
import { t } from '../../core/text.ts'
import type { Settings } from '../../settings/catalog.ts'
import { type PipeFrom, pipeFrom } from '../../settings/pipe-from.ts'
import { defaultFolder } from '../../settings/settings.ts'
import type { Again } from '../../agents/holds.ts'
import { BgWhatKind } from '../../agents/start.ts'
import { type Result, Tone, bad, ok, warn } from '../../core/result.ts'
import { type AttachOptions, type Attached, BRIEF_LABEL, attachLine, readAttached, recordAttached } from './attach.ts'
import { DueAct, isDue, openers } from './autostart.ts'
import { pipeQueries, readCache, writeCache } from './cache.ts'
import { findCheckouts, repoKey } from '../../clients/forge/checkout.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import type { Watching } from '../../clients/forge/watching.ts'
import type { MonitorsWorld } from './monitors-world.ts'
import { MOST_STARTS, type ReviewState, reviewAgents } from './review-agents.ts'
import { type Gate, GateKind, GateResultWhy, type Pipe, type PipeHost, keptDismissed, keptSkips, parsePipeTarget, pipeKey, targetLabel } from '../../clients/forge/pipelines.ts'
import type { JobLog, PipeJob, PipeRead } from '../../clients/forge/pipe-jobs.ts'
import type { RetriedJob } from '../../server/module.ts'
import { isOfRun } from './retried.ts'
import { type AutoPr, type OpenedPr, unlisted } from './opened.ts'
import { attachDefaults } from './options.ts'
import { MonitorKind, RunGroup, type RunRow, babysitting, refLabel, runRows } from './rows.ts'
import { configuredHosts, inUse, projectsOf } from '../../clients/forge/hosts.ts'
import { isHeadPipe } from '../../clients/forge/head-pipe.ts'

const log = logger('monitors')

const AUTO_LINE = 'Started: automatically, on a pipeline you triggered'

type MonitorsData = {
  hosts: HostResult[]
  refreshing: boolean
  pipes: { hosts: PipeHost[]; sources: PipeFrom[]; skipped: Record<string, string>; dismissed: Set<string>; refreshing: boolean; rev: number }
  attached: Attached
  checkouts: Map<string, string>
  autoWaits: Map<string, string>
}

export type Monitors = {
  data: MonitorsData
  running: () => RunRow[]
  babysitting: () => string[]
  monitorDue: (pr: Pr) => boolean
  findClones: () => void
  refresh: () => Promise<void>
  refreshPrs: () => Promise<void>
  refreshPipes: () => Promise<void>
  arePipesBehind: () => boolean
  refreshForge: (forge: ForgeId) => Promise<void>
  startOpened: (pr: OpenedPr) => Promise<void>
  poll: () => void
  startPrs: (prs: readonly Pr[], o: AttachOptions, images?: readonly Image[]) => Promise<Result>
  watchPipe: (target: string, o?: { auto?: boolean }) => Promise<Result>
  runGate: (pipe: Pipe, gate: Gate) => Promise<Result>
  jobsOf: (pipe: Pipe) => Promise<PipeRead>
  lastJobsOf: (pipe: Pipe) => Promise<PipeRead>
  jobLog: (pipe: Pipe, job: PipeJob) => Promise<JobLog>
  cancelJob: (pipe: Pipe, job?: PipeJob) => Promise<Result>
  retryAll: (pipe: Pipe) => Promise<Result>
  jobRetried: (job: RetriedJob) => Promise<void>
  dismiss: (pipeKey: string, on: boolean) => void
  reviewStates: () => Map<string, ReviewState>
}

const sameHost = (a: { forge: string; host: string }, b: { forge: string; host: string }): boolean => a.forge === b.forge && a.host === b.host

const FORGES: readonly ForgeId[] = [ForgeId.Gh, ForgeId.Gl]
const MOST_RUNNING = 20
const MOST_READS = 10
const MOST_HEAD_READS = 3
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

export function monitors(w: MonitorsWorld, agents: () => readonly Agent[], proposals: () => readonly Proposal[], authorLineOf: (url: string, openedBy?: string) => Promise<string> = () => Promise.resolve('')): Monitors {
  const cached = readCache(w.cacheFile)
  const d: MonitorsData = {
    hosts: inUse(cached.prs, w.settings()),
    refreshing: false,
    pipes: {
      hosts: inUse(cached.pipes.hosts, w.settings()),
      sources: cached.pipes.sources,
      skipped: cached.pipes.skipped,
      dismissed: new Set(cached.pipes.dismissed),
      refreshing: false,
      rev: 0,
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

  const isSignedIn = (): boolean => inUse(d.hosts, w.settings()).some(h => h.ok && h.me)
  const arePipesBehind = (): boolean => isSignedIn() && pipeFrom(w.settings()['monitors.pipelines.show']).some(f => !d.pipes.sources.includes(f))

  const readMeanwhile = new Map<string, Pipe>()
  const newerOf = (fetched: Pipe): Pipe => {
    const read = readMeanwhile.get(pipeKey(fetched))
    return read && (read.updated ?? '') >= (fetched.updated ?? '') ? { ...read, from: fetched.from, pr: fetched.pr, prRef: fetched.prRef } : fetched
  }

  const fetchPipes = async (): Promise<void> => {
    readMeanwhile.clear()
    const p = d.pipes
    const v = w.settings()
    if (isSignedIn()) p.sources = pipeFrom(v['monitors.pipelines.show'])
    const queries = pipeQueries(v, inUse(d.hosts, v), running(), d.checkouts.keys(), w.now()).filter(q => !paused(d.hosts.find(h => sameHost(h, q))))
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
      const results = [...fetched, ...down].map(h => ({ ...h, pipes: h.pipes.map(newerOf) }))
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

  const paused = (h: HostResult | undefined): boolean => !!h && !h.ok && h.why === Why.Limited && (h.until ?? 0) > w.now()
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
  const prsOf: Record<ForgeId, () => Promise<void>> = { gh: serial(() => fetchPrs(ForgeId.Gh)), gl: serial(() => fetchPrs(ForgeId.Gl)) }
  const refreshPrs = async (forges: readonly ForgeId[] = FORGES): Promise<void> => {
    findClones()
    await Promise.all(forges.map(f => prsOf[f]()))
  }

  const reviews = reviewAgents({
    run: w.run,
    start: async (spec, id, again) => {
      if (!w.plugin()) return { err: pluginMissing(), jobId: '' }
      const r = await w.start(launch(spec), spec.cwd, {
        id,
        kind: BgWhatKind.Agent,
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
    const what = { id, kind: BgWhatKind.Monitor, title: o.title, isAuto: o.isAuto, again: o.again, fields: { skill: spec.skill, model: spec.model, effort: spec.effort, ...o.fields } }
    return (await w.start(launch(spec), spec.cwd, what)).err
  }

  async function once(key: string, start: () => Promise<Result>): Promise<Result> {
    if (starting.has(key)) {
      log.debug('monitor already starting', { id: key })
      return { isOk: true, tone: Tone.Info, message: t('monitors.notes.starting', { n: 1 }) }
    }
    starting.add(key)
    try {
      return await start()
    } finally {
      starting.delete(key)
    }
  }

  async function startPr(pr: OpenedPr, o: AttachOptions, images: readonly Image[], auto: boolean): Promise<string> {
    const cwd = d.checkouts.get(repoKey(pr.host, pr.repo))
    if (!cwd) return t('monitors.notes.noCheckout', { repo: pr.repo })
    const v = w.settings()
    const author = await authorLineOf(pr.url, pr.openedBy)
    return spawnMonitor(
      {
        kind: 'monitor',
        skill: MonitorId.Pr,
        target: pr.url,
        coder: v['general.coder'],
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

  type Launched = { started: OpenedPr[]; failed: { pr: OpenedPr; err: string }[]; busy: number }

  async function launchPrs(all: readonly OpenedPr[], o: AttachOptions, images: readonly Image[], auto: boolean): Promise<Launched> {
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

  async function startPrs(all: readonly OpenedPr[], o: AttachOptions, images: readonly Image[] = [], auto = false): Promise<Result> {
    const { started, failed, busy } = await launchPrs(all, o, images, auto)
    if (busy === all.length) return { isOk: true, tone: Tone.Info, message: t('monitors.notes.starting', { n: all.length }) }
    const refs = started.map(p => prRef(p.forge, p.number)).join(', ')
    const said = started.length ? t('monitors.notes.started', { n: started.length, refs }) : ''
    if (!failed.length) return ok(said)
    const what = failed.map(f => `${refLabel(f.pr.forge, f.pr.repo, f.pr.number)}: ${f.err}`).join('; ')
    return { ...bad([said, t('monitors.notes.startFailed', { what })].filter(Boolean).join(' · ')), isOk: started.length > 0 }
  }

  const failedAt = new Map<string, number>()
  const justOpened: AutoPr[] = []

  function dueForMonitor(prs: readonly AutoPr[], v: Settings): AutoPr[] {
    const had = new Set([
      ...running()
        .filter(r => r.pr && !r.standIn)
        .map(r => sameUrl(r.pr!.url)),
      ...Object.keys(d.attached).map(sameUrl),
    ])
    return prs.filter(pr => isDue(pr, v.automations, DueAct.Monitor, w.now()) && !had.has(sameUrl(pr.url)))
  }

  async function autoStartPrs(): Promise<void> {
    const v = w.settings()
    const live = running().filter(r => r.kind === MonitorKind.Pr && !r.standIn && r.group !== RunGroup.Ended).length
    const listed = inUse(d.hosts, v).flatMap(h => h.prs)
    const due = dueForMonitor([...listed, ...unlisted(justOpened.splice(0), listed)], v)
    const waits = new Map<string, string>()
    if (due.length) {
      log.debug('monitors auto-starting', { n: due.length })
      const hasClone = (pr: AutoPr): boolean => d.checkouts.has(repoKey(pr.host, pr.repo))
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

  async function startOpened(pr: OpenedPr): Promise<void> {
    if (!configuredHosts(w.settings()).some(h => sameHost(h, pr))) return
    findClones()
    justOpened.push({ ...pr, author: '', mine: true, createdAt: w.now() })
    await autoStart()
  }

  async function readAndStart(forges?: readonly ForgeId[]): Promise<void> {
    await refreshPrs(forges)
    await autoStart().catch(err => log.error('monitors not auto-started', { err: errorMessage(err) }))
    void reviews.check(d.hosts, d.checkouts).catch(err => log.error('review agents not checked', { err: errorMessage(err) }))
  }

  const headReads = new Map<string, { head: string; n: number }>()
  const canAct = (pr: Pr): boolean =>
    d.pipes.hosts.some(h => h.pipes.some(p => isHeadPipe({ sha: pr.sha, pipeline: pr.headPipeline }, p) && (pr.pipeline.state === 'failed' ? p.broken?.length : p.gates.length)))

  function lacksHeadPipes(): boolean {
    const v = w.settings()
    const hosts = inUse(d.hosts, v).filter(h => h.ok)
    const all = hosts.flatMap(h => h.prs)
    const open = new Set(all.map(pr => pr.url))
    for (const url of headReads.keys()) if (!open.has(url)) headReads.delete(url)
    const stuck = all.filter(pr => pr.sha && (pr.pipeline.state === 'failed' || pr.pipeline.state === 'manual') && !canAct(pr))
    if (!stuck.length) return false
    const shown = new Set(pipeQueries(v, hosts, running(), d.checkouts.keys(), w.now()).flatMap(q => q.prs.map(p => sameUrl(p.url))))
    const due = stuck.filter(pr => {
      const head = [pr.sha, pr.headPipeline, pr.pipeline.state].join(' ')
      const had = headReads.get(pr.url)
      const n = had?.head === head ? had.n : 0
      if (!shown.has(sameUrl(pr.url)) || n >= MOST_HEAD_READS) return false
      headReads.set(pr.url, { head, n: n + 1 })
      return true
    })
    if (due.length) log.debug('pipelines behind their PRs', { n: due.length })
    return due.length > 0
  }

  async function refreshForge(forge: ForgeId): Promise<void> {
    await readAndStart([forge])
    if (lacksHeadPipes()) void refreshPipes().catch(err => log.warn('pipelines not refreshed', { err: errorMessage(err) }))
  }

  const polling = new Set<ForgeId>()
  function poll(): void {
    const v = w.settings()
    const on = configuredHosts(v)
    for (const forge of FORGES) {
      if (polling.has(forge) || !on.some(h => h.forge === forge) || Math.abs(w.now() - lastRead[forge]) < v[POLL_KEY[forge]] * 1000) continue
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
          skill: MonitorId.Pr,
          target,
          lines: ['Until: finished', ...(o.auto ? [AUTO_LINE] : [])],
          coder: v['general.coder'],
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

  const readingJobs = new Map<string, Promise<PipeRead>>()
  const lastJobs = new Map<string, PipeRead>()

  async function readJobs(pipe: Pipe): Promise<PipeRead> {
    const key = pipeKey(pipe)
    const read = await w.jobs.read(pipe)
    lastJobs.delete(key)
    lastJobs.set(key, read)
    for (const old of [...lastJobs.keys()].slice(0, -MOST_READS)) lastJobs.delete(old)
    readMeanwhile.set(key, read.pipe)
    const p = d.pipes
    const had = p.hosts.find(h => sameHost(h, pipe))?.pipes.find(x => pipeKey(x) === key)
    if (had && JSON.stringify(had) !== JSON.stringify(read.pipe)) {
      p.hosts = p.hosts.map(h => (sameHost(h, pipe) ? { ...h, pipes: h.pipes.map(x => (pipeKey(x) === key ? read.pipe : x)) } : h))
      p.rev++
      save()
    }
    return read
  }

  function jobsOf(pipe: Pipe): Promise<PipeRead> {
    const key = pipeKey(pipe)
    const now = readingJobs.get(key)
    if (now) return now
    const read = readJobs(pipe).finally(() => readingJobs.delete(key))
    readingJobs.set(key, read)
    return read
  }

  const refOf = (pipe: Pipe): string => (pipe.pr ? pipe.prRef : pipe.ref)

  const reread = async (pipe: Pipe): Promise<void> => {
    await readJobs(pipe).catch(err => log.warn('pipeline not read after an action', { id: pipeKey(pipe), err: errorMessage(err) }))
  }

  async function acted(pipe: Pipe, work: () => Promise<void>, said: string, what: string): Promise<Result> {
    try {
      await work()
    } catch (err) {
      if (isUnanswered(err)) {
        await reread(pipe)
        return bad(t('monitors.pipes.notes.unanswered', { what, err: errorMessage(err) }))
      }
      return bad(t('monitors.pipes.notes.notDone', { what, err: errorMessage(err) }))
    }
    await reread(pipe)
    return ok(said)
  }

  async function jobRetried({ id, runId }: RetriedJob): Promise<void> {
    const its = d.pipes.hosts.flatMap(h => h.pipes).filter(p => isOfRun(runId, p) || p.broken?.some(j => j.id === id))
    await Promise.all(its.map(reread))
  }

  const cancelJob = (pipe: Pipe, job?: PipeJob): Promise<Result> => {
    const what = job ? job.name : t('monitors.pipes.notes.wholePipe', { ref: refOf(pipe) })
    return acted(pipe, () => w.jobs.cancel(pipe, job), t('monitors.pipes.notes.canceled', { what }), t('monitors.pipes.notes.cancel', { what }))
  }
  const retryAll = (pipe: Pipe): Promise<Result> =>
    acted(pipe, () => w.jobs.retryAll(pipe), t('monitors.pipes.notes.retriedAll', { ref: refOf(pipe) }), t('monitors.pipes.notes.retryAll', { ref: refOf(pipe) }))

  async function runGate(pipe: Pipe, gate: Gate): Promise<Result> {
    const words = { job: gate.name, ref: refOf(pipe) }
    const r = await w.pipelines.run(pipe, gate)
    await refreshPipes().catch(err => log.warn('pipelines not refreshed', { err: errorMessage(err) }))
    if (r.ok) return ok(t(gate.kind === GateKind.Deployment ? 'monitors.pipes.notes.approved' : 'monitors.pipes.notes.ran', { ...words, env: gate.env }))
    if (r.why === GateResultWhy.Changed) return warn(t('monitors.pipes.notes.changed', { ...words, why: r.err }))
    if (r.isUnsure) return bad(t('monitors.pipes.notes.unanswered', { what: t('monitors.pipes.notes.run', { what: gate.name }), err: r.err }))
    return bad(t('monitors.pipes.notes.failed', { ...words, err: r.err }))
  }

  return {
    data: d,
    running,
    babysitting: () => [...[...starting].map(key => key.replace(/^pipe:/, '')), ...babysitting([...agents()])],
    monitorDue: pr => !d.autoWaits.has(sameUrl(pr.url)) && dueForMonitor([pr], w.settings()).length > 0,
    findClones,
    refresh: async () => {
      await readAndStart()
      await refreshPipes()
    },
    refreshPrs,
    refreshPipes,
    arePipesBehind,
    refreshForge,
    startOpened,
    poll,
    startPrs,
    watchPipe,
    runGate,
    jobsOf,
    lastJobsOf: async pipe => lastJobs.get(pipeKey(pipe)) ?? jobsOf(pipe),
    jobLog: (pipe, job) => w.jobs.log(pipe, job),
    cancelJob,
    retryAll,
    jobRetried,
    dismiss: (key, on) => {
      if (on) d.pipes.dismissed.add(key)
      else d.pipes.dismissed.delete(key)
      save()
    },
    reviewStates: () => reviews.states(),
  }
}
