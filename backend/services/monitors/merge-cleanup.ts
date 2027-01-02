import { readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { Agent } from '../../agents/classify.ts'
import type { Git } from '../../core/git.ts'
import { errorMessage, logger, warnOnce } from '../../core/log.ts'
import { realOf } from '../../core/paths.ts'
import { isDir } from '../../core/repos.ts'
import { prRef, sameUrl } from '../../core/pr-label.ts'
import { parsePrUrl } from '../../core/pr-url.ts'
import type { RunResult } from '../../core/proc.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import { steadyClock } from '../../core/steady.ts'
import { t } from '../../core/text.ts'
import { type Rule, appOf, find } from '../../settings/automations.ts'
import type { Settings } from '../../settings/catalog.ts'
import { Closable } from '../../agents/control.ts'
import { type RemovalWorld, deleteRest, removeWorktree, withGitLock } from '../../agents/remove-worktree.ts'
import type { AgentPr } from '../../clients/forge/agent-prs.ts'
import type { Result } from '../../core/result.ts'
import { loadNotes, prBase, setNotes } from './watchers/babysit.ts'
import { ForgeId } from '../../core/forge.ts'
import { FORGES } from './close-picks.ts'
import { type GonePr, type MergedPr, PrState } from '../../clients/forge/pr-state.ts'

export type { MergedPr }

const log = logger('monitors')

const WorktreeOutcomeKind = { Off: 'off', None: 'none' } as const
type WorktreeOutcomeKind = (typeof WorktreeOutcomeKind)[keyof typeof WorktreeOutcomeKind]
export type WorktreeOutcome =
  | { kind: WorktreeOutcomeKind }
  | { kind: 'removed'; worktree: string; branch: string; rest?: string }
  | { kind: 'kept'; worktree: string; lost: string[] }
  | { kind: 'failed'; worktree: string; err: string }

export type WorktreeWorld = RemovalWorld & {
  settings: () => Settings
  note: (title: string, message: string, session: string) => void
  isUsed?: (worktree: string, session: string) => boolean
}

export function babysitNotes(pr: Pick<MergedPr, 'host' | 'repo' | 'number'>): string[] {
  const base = prBase({ host: pr.host, project: pr.repo }, pr.number)
  const name = basename(base)
  let names: string[]
  try {
    names = readdirSync(dirname(base))
  } catch (err) {
    warnOnce(log, 'babysit notes unreadable', err, { path: dirname(base) })
    return []
  }
  return names
    .filter(f => f.startsWith(`${name}.`) && f.endsWith('.notes.json'))
    .map(f => join(dirname(base), f))
    .sort()
}

export const notesSession = (path: string, pr: Pick<MergedPr, 'host' | 'repo' | 'number'>): string =>
  basename(path).slice(basename(prBase({ host: pr.host, project: pr.repo }, pr.number)).length + 1, -'.notes.json'.length)

async function listedBranch(git: Git, clone: string, worktree: string): Promise<string | null> {
  const r = await git(clone, ['worktree', 'list', '--porcelain'])
  if (!r.ok) return null
  let at: string | null = null
  for (const line of r.out.split('\n')) {
    if (line.startsWith('worktree ')) at = realOf(line.slice('worktree '.length))
    else if (line.startsWith('branch ') && at === worktree) return line.slice('branch refs/heads/'.length)
  }
  return null
}

const count = (r: RunResult): number => (r.ok ? Number(r.out.trim()) || 0 : 0)

export async function whatWouldBeLost(git: Git, worktree: string, lease?: string): Promise<string[] | null> {
  const [status, ahead] = await Promise.all([
    git(worktree, ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none']),
    git(worktree, ['rev-list', '--count', 'HEAD', '--not', '--remotes', ...(lease ? [lease] : [])]),
  ])
  if (!status.ok || !ahead.ok) return null
  const dirty = status.out.split('\n').filter(l => l.trim()).length
  const unpushed = count(ahead)
  return [...(dirty ? [t('monitors.merged.uncommitted', { n: dirty })] : []), ...(unpushed ? [t('monitors.merged.unpushed', { n: unpushed })] : [])]
}

const cleansMonitor = (rules: readonly Rule[], pr: Pick<MergedPr, 'forge'>): boolean => find(rules, appOf(pr.forge), 'merged', 'monitor') !== undefined
const closesOn = (rules: readonly Rule[], forge: MergedPr['forge'], state: GonePr['state']): boolean => find(rules, appOf(forge), state, 'session') !== undefined

const closesAny = (rules: readonly Rule[]): boolean => FORGES.some(f => closesOn(rules, f, PrState.Merged) || closesOn(rules, f, PrState.Closed))
const wantsMerges = (rules: readonly Rule[]): boolean => closesAny(rules) || FORGES.some(forge => cleansMonitor(rules, { forge }))

export async function cleanBabysitWorktree(pr: MergedPr, path: string, w: WorktreeWorld): Promise<WorktreeOutcome> {
  if (!cleansMonitor(w.settings().automations, pr)) return { kind: WorktreeOutcomeKind.Off }
  return withGitLock(`${path}.cleanup.lock`, w, kept => cleanLocked(pr, path, kept))
}

const babysitBranch = (pr: Pick<MergedPr, 'number'>): string => `babysit-PR${pr.number}`
const isBabysitBranch = (branch: string, pr: Pick<MergedPr, 'forge' | 'number'>): boolean => branch === babysitBranch(pr) || (pr.forge === ForgeId.Gl && branch === `babysit-MR${pr.number}`)

function keptBabysit(pr: MergedPr, path: string, worktree: string, lost: string[], w: WorktreeWorld): WorktreeOutcome {
  if (loadNotes(path).cleanup !== 'kept') {
    const words = { ref: `${pr.repo}${prRef(pr.forge, pr.number)}`, path: worktree, lost: lost.join(t('monitors.merged.and')) }
    w.note(t('monitors.merged.keptTitle', words), t('monitors.merged.keptMessage', words), notesSession(path, pr))
    setNotes(path, ['cleanup=kept'])
  }
  w.log.info('babysit worktree kept', { id: pr.url, path: worktree, lost })
  return { kind: 'kept', worktree, lost }
}

async function cleanLocked(pr: MergedPr, path: string, w: WorktreeWorld): Promise<WorktreeOutcome> {
  const notes = loadNotes(path)
  if (!notes.worktree || !notes.clone) return { kind: WorktreeOutcomeKind.None }
  const clone = realOf(notes.clone)
  const worktree = realOf(notes.worktree)
  if (notes.cleanup === 'removed') return { kind: 'removed', worktree, branch: babysitBranch(pr) }
  const ours = basename(worktree) === `babysit-${pr.number}` && dirname(worktree) === join(clone, '.claude', 'worktrees')
  const branch = ours && isDir(worktree) ? await listedBranch(w.git, clone, worktree) : null
  if (!branch || !isBabysitBranch(branch, pr)) {
    w.log.info('babysit worktree skipped', { id: pr.url, path: worktree, why: ours ? 'not a babysit worktree now' : 'not made by babysit' })
    return { kind: WorktreeOutcomeKind.None }
  }
  const lostAt = (at: string) => whatWouldBeLost(w.git, at, notes.lease_sha)
  const lost = await lostAt(worktree)
  if (lost === null) {
    w.log.error('babysit worktree not checked', { id: pr.url, path: worktree })
    return { kind: 'failed', worktree, err: t('monitors.merged.unchecked') }
  }
  if (lost.length) return keptBabysit(pr, path, worktree, lost, w)
  const isUsed = () => w.isUsed?.(worktree, notesSession(path, pr)) ?? false
  const removal = await removeWorktree({ repo: clone, path: worktree, branch, lostAt, isUsed }, w)
  if (removal.kind === 'lost') return keptBabysit(pr, path, worktree, removal.lost, w)
  if (removal.kind === 'used') {
    w.log.info('babysit worktree skipped', { id: pr.url, path: worktree, why: 'an agent uses it, or it changed' })
    return { kind: WorktreeOutcomeKind.None }
  }
  if (removal.kind === 'failed') {
    w.log.error('babysit worktree not removed', { id: pr.url, path: worktree, err: removal.err })
    return { kind: 'failed', worktree, err: removal.err }
  }
  if (removal.branchErr) w.log.warn('babysit branch not deleted', { id: pr.url, branch, err: removal.branchErr })
  setNotes(path, ['cleanup=removed'])
  w.log.info('babysit worktree removed', { id: pr.url, path: worktree, branch, ok: !removal.branchErr })
  return { kind: 'removed', worktree, branch, rest: removal.rest }
}

export function worktreeLine(o: WorktreeOutcome): string {
  if (o.kind === 'removed') return t('monitors.merged.lineRemoved', { path: o.worktree, branch: o.branch })
  if (o.kind === 'kept') return t('monitors.merged.lineKept', { path: o.worktree, lost: o.lost.join(t('monitors.merged.and')) })
  if (o.kind === 'failed') return t('monitors.merged.lineFailed', { path: o.worktree, err: o.err })
  return ''
}

export type CleanupWorld = WorktreeWorld & {
  agents: () => readonly Agent[]
  prsOf: (a: Agent) => AgentPr[]
  pickOf: (session: string) => boolean | undefined
  isOpeningPr: (a: Agent) => boolean
  hasProposal: (a: Agent) => boolean
  closable: (a: Agent) => Closable
  close: (a: Agent) => Promise<Result>
  babysitLive: (pr: Pick<MergedPr, 'url'>, session: string) => boolean
  file: string
  now: () => number
}

export type MergeCleanup = {
  gone: (g: GonePr) => Promise<void>
  open: (urls: readonly string[]) => void
  tick: () => Promise<void>
  isWanted: () => boolean
}

type Saved = { matched: Record<string, string[]>; merged: Record<string, number>; unruled: Record<string, number>; shut: string[] }

const KEEP_MERGED_MS = 7 * 24 * 3600_000
export const FORGET_SESSION_MS = 2 * 60_000
const CLOSE_AGAIN_MS = 10 * 60_000
const MOST_WAIT_MS = 24 * 3600_000

const SAVED_AS = 2

const parseSaved = (v: unknown): Saved => {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
  const obj = (x: unknown): Record<string, unknown> => (typeof x === 'object' && x !== null && !Array.isArray(x) ? (x as Record<string, unknown>) : {})
  const times = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter((e): e is [string, number] => typeof e[1] === 'number'))
  return {
    matched: Object.fromEntries(Object.entries(o.v === SAVED_AS ? obj(o.matched) : {}).flatMap(([k, urls]) => (Array.isArray(urls) ? [[k, urls.filter((u): u is string => typeof u === 'string')]] : []))),
    merged: times(obj(o.merged)),
    unruled: times(obj(o.unruled)),
    shut: Array.isArray(o.shut) ? o.shut.filter((u): u is string => typeof u === 'string') : [],
  }
}

export function mergeCleanup(w: CleanupWorld): MergeCleanup {
  const saved = readStateFile({ file: w.file, parse: parseSaved, log: w.log, unreadable: 'merge cleanup file unreadable' })
  const matched = new Map(Object.entries(saved.matched).map(([id, urls]) => [id, new Set(urls)]))
  const merged = new Map(Object.entries(saved.merged))
  const unruled = new Map(Object.entries(saved.unruled))
  const shut = new Set(saved.shut)
  const done = new Map<string, ReadonlySet<string>>()
  const passed = steadyClock(w.now)
  const failed = new Map<string, { tries: number; at: number }>()
  const missing = new Map<string, number>()
  let closing: Promise<void> | null = null
  let said = ''

  const save = () => {
    const now = w.now()
    const held = new Set([...matched.values()].flatMap(urls => [...urls]))
    for (const ended of [merged, unruled]) for (const [url, at] of ended) if (now - at > KEEP_MERGED_MS && !held.has(url)) ended.delete(url)
    for (const url of shut) if (!merged.has(url)) shut.delete(url)
    const next = JSON.stringify({ v: SAVED_AS, matched: Object.fromEntries([...matched].map(([id, urls]) => [id, [...urls].sort()])), merged: Object.fromEntries(merged), unruled: Object.fromEntries(unruled), ...(shut.size ? { shut: [...shut].sort() } : {}) })
    if (next === said) return
    try {
      writeStateFile(w.file, JSON.parse(next))
      said = next
    } catch (err) {
      w.log.warn('merge cleanup file not written', { path: w.file, err: errorMessage(err) })
    }
  }

  function track(agents: readonly Agent[], mayClose: (id: string) => boolean): void {
    const here = new Set(agents.map(a => a.id))
    const now = passed()
    for (const a of agents)
      for (const id of a.formerIds ?? []) {
        const urls = matched.get(id)
        if (!urls) continue
        matched.set(a.id, new Set([...urls, ...(matched.get(a.id) ?? [])]))
        matched.delete(id)
      }
    for (const id of missing.keys()) if (here.has(id)) missing.delete(id)
    for (const id of matched.keys()) {
      if (here.has(id)) continue
      const since = missing.get(id) ?? now
      missing.set(id, since)
      if (now - since < FORGET_SESSION_MS) continue
      matched.delete(id)
      missing.delete(id)
    }
    for (const seen of [done, failed]) for (const id of seen.keys()) if (!here.has(id)) seen.delete(id)
    for (const a of agents) {
      if (!mayClose(a.id)) continue
      const urls = w.prsOf(a).map(p => sameUrl(p.url)).filter(url => !done.get(a.id)?.has(url))
      if (!urls.length) continue
      matched.set(a.id, new Set([...(matched.get(a.id) ?? []), ...urls]))
    }
  }

  const isWaiting = (id: string): boolean => {
    const last = failed.get(id)
    return last !== undefined && passed() - last.at < Math.min(CLOSE_AGAIN_MS * 2 ** (last.tries - 1), MOST_WAIT_MS)
  }

  function counts(url: string, isPicked = false): boolean {
    const forge = merged.has(url) ? parsePrUrl(url)?.forge : undefined
    if (forge && closesOn(w.settings().automations, forge, shut.has(url) ? PrState.Closed : PrState.Merged)) return true
    return isPicked && (unruled.has(url) || (merged.has(url) && !shut.has(url)))
  }

  const isPicked = (): boolean => w.agents().some(a => w.pickOf(a.id))

  async function closeMerged(): Promise<void> {
    const isRuled = closesAny(w.settings().automations)
    const mayClose = (id: string): boolean => isRuled || w.pickOf(id) === true
    for (const id of matched.keys()) if (!mayClose(id)) matched.delete(id)
    const agents = w.agents()
    track(agents, mayClose)
    for (const { id } of agents) {
      const urls = matched.get(id)
      const pick = w.pickOf(id)
      if (pick === false || !urls?.size || ![...urls].every(u => counts(u, pick))) continue
      const a = w.agents().find(x => x.id === id)
      if (!a || isWaiting(id)) continue
      const can = w.closable(a)
      if (can === Closable.Busy || w.isOpeningPr(a) || w.hasProposal(a) || [...urls].some(url => w.babysitLive({ url }, a.id))) continue
      matched.delete(a.id)
      done.set(a.id, new Set([...(done.get(a.id) ?? []), ...urls]))
      const prs = [...urls].sort()
      if (can === Closable.Never) {
        w.log.info('merged session not closed', { id: a.id, prs, why: 'nothing to close' })
        continue
      }
      try {
        const r = await w.close(a)
        if (r.isOk) {
          failed.delete(a.id)
          w.log.info('merged session closed', { id: a.id, title: a.title, prs })
          continue
        }
        w.log.warn('merged session not closed', { id: a.id, prs, err: r.message })
      } catch (err) {
        w.log.error('merged session not closed', { id: a.id, prs, err: errorMessage(err) })
      }
      matched.set(a.id, urls)
      failed.set(a.id, { tries: (failed.get(a.id)?.tries ?? 0) + 1, at: passed() })
    }
    save()
  }

  const tick = (): Promise<void> => {
    closing ??= closeMerged().finally(() => {
      closing = null
    })
    return closing
  }

  const isWanted = (): boolean => wantsMerges(w.settings().automations) || isPicked()

  return {
    tick,
    isWanted,
    open: urls => {
      const again = urls.map(sameUrl).filter(u => merged.delete(u))
      if (!again.length) return
      w.log.info('prs open again', { prs: again })
      save()
    },
    gone: async ({ pr, state }) => {
      if (!isWanted()) return
      const rules = w.settings().automations
      w.log.info('pr ended', { id: pr.url, state })
      const isRuled = closesOn(rules, pr.forge, state)
      if (isRuled || state === PrState.Merged) {
        const ended = isRuled ? merged : unruled
        ended.set(sameUrl(pr.url), w.now())
        if (state === PrState.Closed) shut.add(sameUrl(pr.url))
        else shut.delete(sameUrl(pr.url))
        save()
        await tick()
      }
      if (state !== PrState.Merged) return
      const isUsed = (worktree: string, session: string): boolean => w.babysitLive(pr, session) || (w.isUsed?.(worktree, session) ?? false)
      for (const path of babysitNotes(pr)) {
        if (w.babysitLive(pr, notesSession(path, pr))) continue
        try {
          const o = await cleanBabysitWorktree(pr, path, { ...w, isUsed })
          if (o.kind === 'removed' && o.rest) void deleteRest(o.rest, w.log)
        } catch (err) {
          w.log.error('babysit worktree not cleaned', { id: pr.url, path, err: errorMessage(err) })
        }
      }
    },
  }
}
