// Watching every pipeline you start: while Settings › Pipelines' Watch every
// one is on, dominusd looks every few minutes for the pipelines and Actions
// runs you triggered (a push, a tag, a merge, a manual run) on the forges
// switched on in Settings › PRs, and starts a pipeline-watch monitor on each
// one still running that nothing watches yet. A scheduled one, or one someone
// else started, isn't yours; a PR's pipeline whose PR a babysitter watches is
// left to the babysitter.
//
// It looks in the projects Settings names, those of your open PRs and those
// you have a clone of. Each pipeline is started on once: a watcher you stop
// isn't started again, which `started` (kept in a file) remembers.

import { CLI, type ForgeId, failure } from '../../core/forge.ts'
import { num, rec, records, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import type { Settings } from '../../settings/catalog.ts'
import type { Result } from '../result.ts'
import { configuredHosts } from './cache.ts'
import type { HostResult, Pr } from './forge.ts'
import { parsePipeTarget, pipeKey } from './pipelines.ts'
import { type RunRow, parsePrUrl, sameUrl } from './rows.ts'

// How often it looks, and how old a pipeline may be and still be watched:
// one that started before dominusd did, or before the setting went on, is
// left alone once it's older than this.
export const EVERY_MS = 2 * 60_000
export const FRESH_MS = 30 * 60_000
// What one look starts at most, so a burst of pushes can't start a crowd.
export const MOST_PER_LOOK = 5
// How long a started pipeline is remembered.
const KEEP_MS = 3 * 24 * 3600_000

// A pipeline or run you triggered. `pr` is the PR or MR it's for (its
// number), 0 for a branch's or a tag's.
export type Mine = { forge: ForgeId; host: string; project: string; id: number; url: string; ref: string; isLive: boolean; at: number; pr: number }

// ------------------------------------------------------------ reading

// Which runs aren't yours to watch, by how they started.
const GL_NOT_YOURS = new Set(['schedule', 'parent_pipeline'])
const GH_NOT_YOURS = new Set(['schedule'])
const GL_LIVE = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'manual', 'scheduled'])
const MR_REF = /^refs\/merge-requests\/(\d+)\//

export function gitlabMine(list: unknown, host: string, project: string, me: string): Mine[] {
  return records(list)
    .filter(p => !GL_NOT_YOURS.has(str(p.source)) && (!rec(p.user).username || str(rec(p.user).username).toLowerCase() === me.toLowerCase()))
    .map(p => ({
      forge: 'gl' as const,
      host,
      project,
      id: num(p.id),
      url: str(p.web_url),
      ref: str(p.ref),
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
      forge: 'gh' as const,
      host,
      project,
      id: num(r.id),
      url: str(r.html_url),
      ref: str(r.head_branch),
      isLive: str(r.status) !== 'completed',
      at: Date.parse(str(r.run_started_at) || str(r.created_at)) || 0,
      pr: num(records(r.pull_requests)[0]?.number),
    }))
    .filter(r => r.id && r.url)
}

// The API path for your recent pipelines or runs in a project.
export function minePath(forge: ForgeId, project: string, me: string, since: number): string {
  const iso = new Date(since).toISOString()
  if (forge === 'gl') return `projects/${encodeURIComponent(project)}/pipelines?username=${encodeURIComponent(me)}&updated_after=${encodeURIComponent(iso)}&per_page=20`
  return `repos/${project}/actions/runs?actor=${encodeURIComponent(me)}&created=${encodeURIComponent(`>=${iso.slice(0, 19)}Z`)}&per_page=20`
}

// ------------------------------------------------------------ choosing

// The projects of a host to look in: Settings', your open PRs' and your
// clones' (checkouts are keyed host/project, lower case).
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

export type Choosing = { running: readonly RunRow[]; prs: readonly Pr[]; started: ReadonlySet<string>; now: number }

// Those to start a watcher on: running, fresh, not started on before, not
// watched by a pipeline monitor, and not a babysat PR's (its own pipeline,
// or its branch's).
export function toWatch(mine: readonly Mine[], c: Choosing): Mine[] {
  const live = c.running.filter(r => r.group !== 'ended' && !r.standIn)
  const piped = new Set(
    live.flatMap(r => {
      const t = r.kind === 'pipe' ? parsePipeTarget(r.pipeTarget) : null
      return t?.id ? [`${t.host}/${t.project}#${t.id}`.toLowerCase()] : []
    }),
  )
  const babysat = live.flatMap(r => {
    const ref = r.kind === 'pr' && r.url ? parsePrUrl(r.url) : null
    if (!ref) return []
    const head = r.pr?.head ?? c.prs.find(p => sameUrl(p.url) === sameUrl(r.url))?.head ?? ''
    return [{ ...ref, head }]
  })
  const isBabysat = (m: Mine) =>
    babysat.some(b => b.forge === m.forge && b.host === m.host.toLowerCase() && b.repo.toLowerCase() === m.project.toLowerCase() && ((m.pr && b.number === m.pr) || (b.head && b.head === m.ref)))
  return mine.filter(
    m => m.isLive && c.now - m.at <= FRESH_MS && !c.started.has(pipeKey(m)) && !piped.has(`${m.host}/${m.project}#${m.id}`.toLowerCase()) && !isBabysat(m),
  )
}

// ------------------------------------------------------------ remembering

type Started = Record<string, number>

const parseStarted = (v: unknown): Started => Object.fromEntries(Object.entries(rec(rec(v).started)).filter((e): e is [string, number] => typeof e[1] === 'number'))

// ------------------------------------------------------------ the look

export type AutoWatchWorld = {
  settings: () => Settings
  // The PR list as last fetched (your login on each host, your open PRs),
  // and fetching it again.
  hosts: () => readonly HostResult[]
  refreshPrs: () => Promise<void>
  running: () => RunRow[]
  checkouts: () => ReadonlyMap<string, string>
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
  watch: (url: string) => Promise<Result>
  file: string
  now: () => number
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
}

export type AutoWatcher = {
  // One look; resolves to the pipelines it started a watcher on.
  look: () => Promise<string[]>
  // Looks every EVERY_MS until stopped.
  start: () => () => void
}

export function autoWatcher(w: AutoWatchWorld): AutoWatcher {
  let looking: Promise<string[]> | null = null

  async function once(): Promise<string[]> {
    const v = w.settings()
    if (!v['monitors.pipelines.autoWatch']) return []
    const wanted = configuredHosts(v)
    if (!wanted.length) return []
    const started = w.now()
    // Your login on each host comes with the PR list.
    const known = () => w.hosts().filter(h => h.ok && h.me)
    if (wanted.some(x => !known().some(h => h.forge === x.forge && h.host === x.host))) await w.refreshPrs()
    const now = w.now()
    const since = now - FRESH_MS
    const hosts = known().filter(h => wanted.some(x => x.forge === h.forge && x.host === h.host))
    const asks = hosts.flatMap(h => projectsOf(h.forge, h.host, v['monitors.pipelines.projects'], w.hosts(), w.checkouts().keys()).map(project => ({ h, project })))
    const found = await pool(asks, 4, async ({ h, project }) => {
      try {
        const answer = await w.call(h.forge, h.host, minePath(h.forge, project, h.me, since))
        return h.forge === 'gl' ? gitlabMine(answer, h.host, project, h.me) : githubMine(answer, h.host, project, h.me)
      } catch (err) {
        const { why, err: message, fields } = failure(err)
        w.log.warn('own pipelines not read', { forge: h.forge, host: h.host, project, why, err: message, ...fields })
        return []
      }
    })
    const kept = readStateFile({ file: w.file, parse: parseStarted, log: w.log, unreadable: 'autowatch file unreadable' })
    const remembered = Object.fromEntries(Object.entries(kept).filter(([, at]) => now - at < KEEP_MS))
    const prs = w.hosts().flatMap(h => h.prs)
    const picked = toWatch(found.flat(), { running: w.running(), prs, started: new Set(Object.keys(remembered)), now }).slice(0, MOST_PER_LOOK)
    const done: string[] = []
    for (const m of picked) {
      // Remembered before it starts: a start that fails isn't tried every look.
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

  // One look at a time: a second while one runs shares it.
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

// gh or glab api, as the pipelines client calls it.
export const forgeCall =
  (json: (cmd: string[]) => Promise<unknown>) =>
  (forge: ForgeId, host: string, path: string): Promise<unknown> =>
    json([CLI[forge], 'api', '--hostname', host, path])
