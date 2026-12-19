import { CLI, ForgeId, failure } from '../../core/forge.ts'
import { num, rec, records, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { ME, appOf, find, live as rulesOn } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import type { Result } from '../result.ts'
import { DueAct } from './autostart.ts'
import { configuredHosts } from './cache.ts'
import type { HostResult, Pr } from './forge.ts'
import { parsePipeTarget, pipeKey } from './pipelines.ts'
import { MonitorKind, type PrRef, RunGroup, type RunRow, parsePrUrl, sameUrl } from './rows.ts'

export const EVERY_MS = 2 * 60_000
export const FRESH_MS = 30 * 60_000
export const UNLISTED_MS = 5 * 60_000
export const MOST_PER_LOOK = 5
const KEEP_MS = 3 * 24 * 3600_000

export type Mine = { forge: ForgeId; host: string; project: string; id: number; url: string; ref: string; sha: string; isLive: boolean; at: number; pr: number }

const GL_NOT_YOURS = new Set(['schedule', 'parent_pipeline'])
const GH_NOT_YOURS = new Set(['schedule'])
const GL_LIVE = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'manual', 'scheduled'])
const MR_REF = /^refs\/merge-requests\/(\d+)\//

export function gitlabMine(list: unknown, host: string, project: string, me: string): Mine[] {
  return records(list)
    .filter(p => !GL_NOT_YOURS.has(str(p.source)) && (!rec(p.user).username || str(rec(p.user).username).toLowerCase() === me.toLowerCase()))
    .map(p => ({
      forge: ForgeId.Gl,
      host,
      project,
      id: num(p.id),
      url: str(p.web_url),
      ref: str(p.ref),
      sha: str(p.sha),
      isLive: GL_LIVE.has(str(p.status)),
      at: Date.parse(str(p.created_at)) || 0,
      pr: Number(MR_REF.exec(str(p.ref))?.[1] ?? 0),
    }))
    .filter(p => p.id && p.url)
}

export function githubMine(answer: unknown, host: string, project: string, me: string): Mine[] {
  const who = (r: Record<string, unknown>) => str(rec(r.triggering_actor).login) || str(rec(r.actor).login)
  return records(rec(answer).workflow_runs)
    .filter(r => !GH_NOT_YOURS.has(str(r.event)) && who(r).toLowerCase() === me.toLowerCase())
    .map(r => ({
      forge: ForgeId.Gh,
      host,
      project,
      id: num(r.id),
      url: str(r.html_url),
      ref: str(r.head_branch),
      sha: str(r.head_sha),
      isLive: str(r.status) !== 'completed',
      at: Date.parse(str(r.run_started_at) || str(r.created_at)) || 0,
      pr: num(records(r.pull_requests)[0]?.number),
    }))
    .filter(r => r.id && r.url)
}

export function minePath(forge: ForgeId, project: string, me: string, since: number): string {
  const iso = new Date(since).toISOString()
  if (forge === ForgeId.Gl) return `projects/${encodeURIComponent(project)}/pipelines?username=${encodeURIComponent(me)}&updated_after=${encodeURIComponent(iso)}&per_page=20`
  return `repos/${project}/actions/runs?actor=${encodeURIComponent(me)}&created=${encodeURIComponent(`>=${iso.slice(0, 19)}Z`)}&per_page=20`
}

export function projectsOf(forge: ForgeId, host: string, configured: readonly string[], prHosts: readonly HostResult[], checkouts: Iterable<string>): string[] {
  const h = host.toLowerCase()
  const bare = h.replace(/:\d+$/, '')
  const out = new Map<string, string>()
  const add = (p: string) => {
    if (p && !out.has(p.toLowerCase())) out.set(p.toLowerCase(), p)
  }
  for (const p of configured) if (p.toLowerCase().startsWith(`${h}/`)) add(p.slice(host.length + 1))
  for (const x of prHosts) if (x.forge === forge && x.host.toLowerCase() === h) for (const pr of x.prs) if (pr.mine) add(pr.repo)
  for (const k of checkouts) if (k.startsWith(`${bare}/`)) add(k.slice(bare.length + 1))
  return [...out.values()]
}

export type Choosing = {
  running: readonly RunRow[]
  babysitting?: readonly string[]
  prs: readonly Pr[]
  monitorDue?: (pr: Pr) => boolean
  monitorsNew?: (forge: ForgeId) => boolean
  followsMerges?: (forge: ForgeId) => boolean
  followed?: ReadonlySet<string>
  baseOf?: (url: string) => string
  started: ReadonlySet<string>
  now: number
}

export function toWatch(mine: readonly Mine[], c: Choosing): Mine[] {
  const live = c.running.filter(r => r.group !== RunGroup.Ended && !r.standIn)
  const piped = new Set(
    live.flatMap(r => {
      const t = r.kind === MonitorKind.Pipe ? parsePipeTarget(r.pipeTarget) : null
      return t?.id ? [`${t.host}/${t.project}#${t.id}`.toLowerCase()] : []
    }),
  )
  const headOf = (url: string): string => c.prs.find(p => sameUrl(p.url) === sameUrl(url))?.head ?? ''
  const babysat = [
    ...live.flatMap(r => {
      const ref = r.kind === MonitorKind.Pr && r.url ? parsePrUrl(r.url) : null
      return ref ? [{ ...ref, url: r.url, head: r.pr?.head ?? headOf(r.url) }] : []
    }),
    ...(c.babysitting ?? []).flatMap(url => {
      const ref = parsePrUrl(url)
      return ref ? [{ ...ref, url, head: headOf(url) }] : []
    }),
  ]
  const isIn = (b: PrRef, m: Mine): boolean => b.forge === m.forge && b.host === m.host.toLowerCase() && b.repo.toLowerCase() === m.project.toLowerCase()
  const isBabysat = (m: Mine) =>
    babysat.some(b => isIn(b, m) && ((m.pr && b.number === m.pr) || (b.head && b.head === m.ref)))
  const prOf = (m: Mine): Pr | undefined =>
    c.prs.find(p => p.forge === m.forge && p.host.toLowerCase() === m.host.toLowerCase() && p.repo.toLowerCase() === m.project.toLowerCase() && (m.pr ? p.number === m.pr : p.mine && p.head === m.ref))
  const isYoung = (m: Mine): boolean => c.now - m.at <= UNLISTED_MS
  const isFollowed = (m: Mine): boolean =>
    (m.sha !== '' && !!c.followed?.has(m.sha)) || (isYoung(m) && !!c.followsMerges?.(m.forge) && babysat.some(b => isIn(b, m) && c.baseOf?.(b.url) === m.ref))
  const isAwaited = (m: Mine): boolean => {
    const pr = prOf(m)
    if (pr) return c.monitorDue?.(pr) ?? false
    return m.pr > 0 && isYoung(m) && (c.monitorsNew?.(m.forge) ?? false)
  }
  return mine.filter(
    m => m.isLive && c.now - m.at <= FRESH_MS && !c.started.has(pipeKey(m)) && !piped.has(`${m.host}/${m.project}#${m.id}`.toLowerCase()) && !isBabysat(m) && !isFollowed(m) && !isAwaited(m),
  )
}

type Started = Record<string, number>

const parseStarted = (v: unknown): Started => Object.fromEntries(Object.entries(rec(rec(v).started)).filter((e): e is [string, number] => typeof e[1] === 'number'))

export type AutoWatchWorld = {
  settings: () => Settings
  hosts: () => readonly HostResult[]
  refreshPrs: () => Promise<void>
  running: () => RunRow[]
  babysitting: () => string[]
  monitorDue: (pr: Pr) => boolean
  followed: () => ReadonlySet<string>
  baseOf: (url: string) => string
  checkouts: () => ReadonlyMap<string, string>
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
  watch: (url: string) => Promise<Result>
  file: string
  now: () => number
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
}

export type AutoWatcher = {
  look: () => Promise<string[]>
  start: () => () => void
}

export function autoWatcher(w: AutoWatchWorld): AutoWatcher {
  let looking: Promise<string[]> | null = null

  async function once(): Promise<string[]> {
    const v = w.settings()
    const wanted = configuredHosts(v).filter(h => find(v.automations, appOf(h.forge), 'run', 'me'))
    if (!wanted.length) return []
    const started = w.now()
    const known = () => w.hosts().filter(h => h.ok && h.me)
    if (wanted.some(x => !known().some(h => h.forge === x.forge && h.host === x.host))) await w.refreshPrs()
    const now = w.now()
    const since = now - FRESH_MS
    const hosts = known().filter(h => wanted.some(x => x.forge === h.forge && x.host === h.host))
    const asks = hosts.flatMap(h => projectsOf(h.forge, h.host, v['monitors.pipelines.projects'], w.hosts(), w.checkouts().keys()).map(project => ({ h, project })))
    const found = await pool(asks, 4, async ({ h, project }) => {
      try {
        const answer = await w.call(h.forge, h.host, minePath(h.forge, project, h.me, since))
        return h.forge === ForgeId.Gl ? gitlabMine(answer, h.host, project, h.me) : githubMine(answer, h.host, project, h.me)
      } catch (err) {
        const { why, err: message, fields } = failure(err)
        w.log.warn('own pipelines not read', { forge: h.forge, host: h.host, project, why, err: message, ...fields })
        return []
      }
    })
    const kept = readStateFile({ file: w.file, parse: parseStarted, log: w.log, unreadable: 'autowatch file unreadable' })
    const remembered = Object.fromEntries(Object.entries(kept).filter(([, at]) => now - at < KEEP_MS))
    const prs = w.hosts().flatMap(h => h.prs)
    const choosing: Choosing = {
      running: w.running(),
      babysitting: w.babysitting(),
      prs,
      monitorDue: w.monitorDue,
      monitorsNew: forge => rulesOn(v.automations, appOf(forge), 'opened').some(r => r.which === ME && r.act === DueAct.Monitor),
      followsMerges: forge => !!find(v.automations, appOf(forge), 'after', 'monitored'),
      followed: w.followed(),
      baseOf: w.baseOf,
      started: new Set(Object.keys(remembered)),
      now,
    }
    const picked = toWatch(found.flat(), choosing).slice(0, MOST_PER_LOOK)
    const done: string[] = []
    for (const m of picked) {
      remembered[pipeKey(m)] = now
      try {
        writeStateFile(w.file, { v: 1, started: remembered })
      } catch (err) {
        w.log.warn('autowatch file not written', { path: w.file, err: errorMessage(err) })
      }
      const r = await w.watch(m.url)
      if (r.isOk) done.push(m.url)
      w.log.info('own pipeline watched', { id: m.url, forge: m.forge, project: m.project, ref: m.ref, ok: r.isOk, ...(r.isOk ? {} : { err: r.message }) })
    }
    w.log.debug('own pipelines looked at', { ms: w.now() - started, projects: asks.length, found: found.flat().length, started: done.length })
    return done
  }

  const look = (): Promise<string[]> => {
    looking ??= once()
      .catch(err => {
        w.log.error('own pipelines look failed', { err: errorMessage(err) })
        return []
      })
      .finally(() => {
        looking = null
      })
    return looking
  }

  return {
    look,
    start: () => {
      const timer = setInterval(() => void look(), EVERY_MS)
      timer.unref()
      return () => clearInterval(timer)
    },
  }
}

export const forgeCall =
  (json: (cmd: string[]) => Promise<unknown>) =>
  (forge: ForgeId, host: string, path: string): Promise<unknown> =>
    json([CLI[forge], 'api', '--hostname', host, path])
