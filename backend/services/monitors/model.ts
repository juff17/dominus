// dominusd's Monitors: the one PR list and pipeline list it fetches for every
// client, kept in one cache between runs; the attach records and clones it
// starts PR monitors with; and the monitors it starts (PR, pipeline, logs).
// Every action returns a Result, which the API hands back as it is.

import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Agent } from '../../agents/classify.ts'
import { type BgSpawn, type MonitorSpec, launch } from '../../agents/launch.ts'
import type { Proposal } from '../../agents/proposals.ts'
import { pluginInstalled, pluginMissing } from '../../core/hub-skills.ts'
import type { ForgeId } from '../../core/forge.ts'
import type { Image } from '../../core/images.ts'
import { type Fields, errorMessage, logger } from '../../core/log.ts'
import { claudeBin, expandHome } from '../../core/paths.ts'
import { type Runner, run } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import type { Settings } from '../../settings/catalog.ts'
import { savedRecents } from '../../settings/prefs.ts'
import { defaultFolder, load as loadSettings } from '../../settings/settings.ts'
import { startInBackground } from '../launch.ts'
import { type Result, bad, ok, warn } from '../result.ts'
import { type AttachOptions, type Attached, BRIEF_LABEL, attachLine, attachedFile, monitorsDir, readAttached, recordAttached } from './attach.ts'
import { configuredHosts, inUse, pipeQueries, readCache, writeCache } from './cache.ts'
import { findCheckouts, repoKey } from './checkout.ts'
import { type ForgeClient, type HostResult, type Pr, forgeClient } from './forge.ts'
import { type LogsSpec, WATCH_FOR_LABEL, logsLines, logsName } from './logs.ts'
import { type ReviewState, reviewAgents, reviewAgentsFile } from './review-agents.ts'
import { type Gate, type Pipe, type PipeHost, type PipelinesClient, gateKey, gateSig, keptDismissed, keptSkips, parsePipeTarget, pipelinesClient, targetLabel } from './pipelines.ts'
import { attachDefaults } from './options.ts'
import { type RunRow, refLabel, runRows, sameUrl } from './rows.ts'
import { type Blocked, blockedSources, kubeconfigs } from './sources.ts'

const log = logger('monitors')

// What a watcher dominusd started on its own is told (the pipeline-watch
// skill reads it): it may act on failures, not only report them.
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
  // Records of the review agents started on their own (review-agents.ts).
  reviewAgentsFile: string
  // git, for a review agent's worktree.
  run: Runner
  // Folders to look for clones in, besides the agents': New agent's recents.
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
  // repoKey → the clone a PR monitor starts in.
  checkouts: Map<string, string>
  // sameUrl → why a PR due a monitor of its own has none yet (no clone, or
  // claude didn't start). It's tried again on the next refresh.
  autoWaits: Map<string, string>
}

export type Monitors = {
  data: MonitorsData
  running: () => RunRow[]
  findClones: () => void
  // Each runs one fetch at a time. A call while one runs waits for the
  // next, which starts once this one is done, so what it hands back is
  // never older than the call. refresh() fetches every forge's PRs, then
  // the pipelines, which need them. refresh() and refreshForge() then start
  // the monitors Settings › PRs asks for on their own.
  refresh: () => Promise<void>
  refreshPrs: () => Promise<void>
  refreshPipes: () => Promise<void>
  // One forge's PRs, read now: a PR just opened on it.
  refreshForge: (forge: ForgeId) => Promise<void>
  // Reads each forge whose Settings › PRs interval has passed since it was
  // last read. dominusd calls it every few seconds.
  poll: () => void
  startPrs: (prs: readonly Pr[], o: AttachOptions, images?: readonly Image[]) => Promise<Result>
  // `auto`: started by dominusd on a pipeline you triggered, which its
  // watcher is told, rather than by you.
  watchPipe: (target: string, o?: { auto?: boolean }) => Promise<Result>
  runGate: (pipe: Pipe, gate: Gate) => Promise<Result>
  startLogs: (spec: LogsSpec) => Promise<Result>
  // Hides a gate until it changes, and a pipeline (or shows it again).
  skipGate: (pipe: Pipe, gate: Gate) => void
  dismiss: (pipeKey: string, on: boolean) => void
  // What a log watcher can't read from in this folder, and why.
  sources: (folder: string) => Blocked
  // By PR address: the review agent started on its own, or why none was.
  reviewStates: () => Map<string, ReviewState>
}

const sameHost = (a: { forge: string; host: string }, b: { forge: string; host: string }): boolean => a.forge === b.forge && a.host === b.host

const FORGES: readonly ForgeId[] = ['gh', 'gl']
const POLL_KEY = { gh: 'monitors.githubPoll', gl: 'monitors.gitlabPoll' } as const

// One run at a time, and a call while it runs gets the run after it.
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
    // The run asked for still runs when this one fails; its caller hears
    // how this one went.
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

export function monitors(w: MonitorsWorld, agents: () => readonly Agent[], proposals: () => readonly Proposal[]): Monitors {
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
  // Keys of the monitors being started, so a second ask leaves it to the first.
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
    const queries = pipeQueries(w.settings(), d.hosts, running(), w.settings()['monitors.pipelines.fromPrs'])
    p.refreshing = true
    const started = w.now()
    try {
      const fetched = await Promise.all(queries.map(q => w.pipelines.fetch(q, p.hosts.find(h => sameHost(h, q)))))
      // A host whose PRs couldn't be read (logged out, no CLI) has no projects
      // to ask when Settings name none: it's carried as failed, with what it
      // had, so its error shows and its skips and dismissals stay.
      const down: PipeHost[] = d.hosts
        .filter(h => !h.ok && !queries.some(q => sameHost(q, h)))
        .map(h => {
          const had = p.hosts.find(x => sameHost(x, h))
          const why = h.ok ? 'failed' : h.why
          // When it was last read, not now; and a host logged out or without
          // its CLI shows no pipelines that only look fresh, as a fetch would.
          return { forge: h.forge, host: h.host, at: had?.at ?? 0, ms: 0, pipes: why === 'failed' ? (had?.pipes ?? []) : [], ok: false, why, err: h.ok ? '' : h.err } satisfies PipeHost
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

  // When each forge's PRs were last asked for, by a poll or a refresh. The
  // first poll comes one interval after dominusd starts.
  const lastRead: Record<ForgeId, number> = { gh: w.now(), gl: w.now() }
  // Forges being read, so d.refreshing holds while any of them is.
  const reading = new Set<ForgeId>()

  // One forge's hosts read again; the other forge's stay as they were read.
  const fetchPrs = async (forge: ForgeId): Promise<void> => {
    const hosts = configuredHosts(w.settings()).filter(h => h.forge === forge)
    lastRead[forge] = w.now()
    reading.add(forge)
    d.refreshing = true
    const started = w.now()
    try {
      const results = await Promise.all(hosts.map(h => w.forge.fetch(h.forge, h.host, d.hosts.find(x => sameHost(x, h)))))
      d.hosts = configuredHosts(w.settings()).flatMap(h => results.find(r => sameHost(r, h)) ?? d.hosts.filter(x => sameHost(x, h)))
      save()
      log.debug('prs refreshed', { forge, ms: w.now() - started, hosts: results.length, ok: results.filter(r => r.ok).length })
    } finally {
      reading.delete(forge)
      d.refreshing = reading.size > 0
    }
  }
  const prsOf: Record<ForgeId, () => Promise<void>> = { gh: serial(() => fetchPrs('gh')), gl: serial(() => fetchPrs('gl')) }
  // Clones made since the last look first: a PR's checkout, and where a
  // pipeline's watcher starts.
  const refreshPrs = async (forges: readonly ForgeId[] = FORGES): Promise<void> => {
    findClones()
    await Promise.all(forges.map(f => prsOf[f]()))
  }

  const reviews = reviewAgents({
    run: w.run,
    start: async (spec, id) => {
      if (!w.plugin()) return { err: pluginMissing(), jobId: '' }
      const r = await startInBackground({ spawn: w.spawn, claude: w.claude(), log, now: w.now }, launch(spec), spec.cwd, {
        id,
        kind: 'agent',
        fields: { skill: 'review', model: spec.model, effort: spec.effort, readOnly: true },
      })
      return { err: r.err, jobId: r.jobId }
    },
    settings: w.settings,
    file: w.reviewAgentsFile,
    now: w.now,
    log,
  })

  // Starts a monitor with claude --bg. Resolves '' once it runs, else what
  // went wrong. `id` names it in the log.
  async function spawnMonitor(spec: MonitorSpec, id: string, fields: Fields = {}): Promise<string> {
    if (!w.plugin()) {
      log.error('monitor not started', { id, skill: spec.skill, err: 'plugin missing' })
      return pluginMissing()
    }
    const what = { id, kind: 'monitor' as const, fields: { skill: spec.skill, model: spec.model, effort: spec.effort, ...fields } }
    return (await startInBackground({ spawn: w.spawn, claude: w.claude(), log, now: w.now }, launch(spec), spec.cwd, what)).err
  }

  // One start per key at a time: a second ask while it runs says it's under
  // way and leaves it to the first.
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
    return spawnMonitor(
      {
        kind: 'monitor',
        skill: 'pr',
        target: pr.url,
        cwd,
        model: o.model,
        effort: o.effort,
        mode: v['newAgent.pr.mode'],
        chrome: v['newAgent.pr.chrome'] === 'on',
        extra: attachLine(o),
        ...(images.length ? { images: [...images] } : {}),
        typed: { label: BRIEF_LABEL, text: o.brief },
      },
      pr.url,
      { until: o.until, ...(auto ? { auto: true } : {}) },
    )
  }

  type Launched = { started: Pr[]; failed: { pr: Pr; err: string }[]; busy: number }

  // Starts each PR not already starting, and records the ones that did.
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

  async function startPrs(all: readonly Pr[], o: AttachOptions, images: readonly Image[] = []): Promise<Result> {
    const { started, failed, busy } = await launchPrs(all, o, images, false)
    if (busy === all.length) return { isOk: true, tone: 'info', message: t('monitors.notes.starting', { n: all.length }) }
    const refs = started.map(p => `${p.forge === 'gh' ? '#' : '!'}${p.number}`).join(', ')
    const said = started.length ? t('monitors.notes.started', { n: started.length, refs }) : ''
    if (!failed.length) return ok(said)
    const what = failed.map(f => `${refLabel(f.pr.forge, f.pr.repo, f.pr.number)}: ${f.err}`).join('; ')
    return { ...bad([said, t('monitors.notes.startFailed', { what })].filter(Boolean).join(' · ')), isOk: started.length > 0 }
  }

  // With Settings' switch on, a babysit for each of your open PRs younger
  // than its days that never had one: none watching or ended in Running,
  // and no attach record, which a start by hand or on its own leaves. So a
  // monitor you stopped isn't started again. One that couldn't start waits
  // with its reason and is tried on the next refresh.
  async function autoStartPrs(): Promise<void> {
    const v = w.settings()
    if (!v['monitors.autoStart']) {
      d.autoWaits = new Map()
      return
    }
    const maxMs = v['monitors.autoStartDays'] * 24 * 3600 * 1000
    const had = new Set([
      ...running()
        .filter(r => r.pr && !r.standIn)
        .map(r => sameUrl(r.pr!.url)),
      ...Object.keys(d.attached).map(sameUrl),
    ])
    const due = inUse(d.hosts, v)
      .flatMap(h => h.prs)
      .filter(pr => pr.mine && pr.createdAt > 0 && w.now() - pr.createdAt < maxMs && !had.has(sameUrl(pr.url)))
    const waits = new Map<string, string>()
    if (due.length) {
      log.debug('monitors auto-starting', { n: due.length })
      const { failed } = await launchPrs(due, { ...attachDefaults(v), brief: '' }, [], true)
      for (const f of failed) waits.set(sameUrl(f.pr.url), f.err)
    }
    d.autoWaits = waits
  }
  const autoStart = serial(autoStartPrs)

  async function refreshForge(forge: ForgeId): Promise<void> {
    await refreshPrs([forge])
    await autoStart().catch(err => log.error('monitors not auto-started', { err: errorMessage(err) }))
  }

  // Each forge switched on, once its Settings › PRs interval has passed
  // since it was last read. Only its PRs: the pipelines wait for a refresh
  // you ask for. One still being read isn't asked again.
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

  // The project's clone, when one was found, else Settings' Default folder.
  function cloneOf(target: string): string {
    const pt = parsePipeTarget(target)
    if (!pt) return ''
    const project = `/${pt.project.toLowerCase()}`
    const hit = [...d.checkouts.entries()].find(([k]) => k.endsWith(project) && (!pt.host || k.startsWith(`${pt.host}/`)))
    return hit?.[1] ?? ''
  }

  const watchPipe = (target: string, o: { auto?: boolean } = {}): Promise<Result> =>
    once(`pipe:${target}`, async () => {
      // A clone made since the last look is looked for before the watcher
      // starts anywhere else.
      if (!cloneOf(target)) findClones()
      const v = w.settings()
      const pt = parsePipeTarget(target)
      const label = pt ? targetLabel(pt) : target
      const err = await spawnMonitor(
        {
          kind: 'monitor',
          skill: 'pipe',
          target,
          lines: ['Until: finished', ...(o.auto ? [AUTO_LINE] : [])],
          cwd: cloneOf(target) || defaultFolder(v),
          model: v['monitors.pipelines.model'],
          effort: v['monitors.pipelines.effort'],
          mode: 'auto',
        },
        target,
      )
      return err ? bad(t('monitors.pipes.notes.watchFailed', { target: label, err })) : ok(t('monitors.pipes.notes.watching', { target: label }))
    })

  // The pipelines are fetched again before it answers, so a client reads
  // them as the gate left them without asking for another fetch.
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
          chrome: v['newAgent.logs.chrome'] === 'on',
        },
        spec.env,
        { path: spec.folder, source: spec.source, level: spec.level, for: spec.for, protected: spec.protected },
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
      // Started beside the pipelines' fetch, not before it: an agent takes
      // seconds to start, and the refresh doesn't wait for it.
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
