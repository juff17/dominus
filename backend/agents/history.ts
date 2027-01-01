import { existsSync, statSync } from 'node:fs'
import { setImmediate as othersTurn } from 'node:timers/promises'
import { join } from 'node:path'
import { holds } from '../core/find.ts'
import { isRecord, num, str } from '../core/json.ts'
import type { Logger } from '../core/log.ts'
import { readStateFile, stateVersion, withFileLock, writeStateFile } from '../core/state-file.ts'
import { startedToDraft, startedToWatch } from './board.ts'
import { repoOf } from './classify.ts'
import type { HookedId } from './coders/coder.ts'
import { isHooked } from './coders/hooked.ts'
import { type AgentRole, type JobReadOnly, type JobRoles, isAgentRole, isHiddenRole, roleOf } from './roles.ts'
import { type Head, type Job, headOf, isFinished, jobTitle } from './stopped.ts'
import { findTranscript } from './tail.ts'

export const How = { Finished: 'finished', Closed: 'closed', Failed: 'failed' } as const
export type How = (typeof How)[keyof typeof How]
export const PastKind = { Agent: 'agent', Monitor: 'monitor', Drafter: 'drafter' } as const
export type PastKind = (typeof PastKind)[keyof typeof PastKind]

type Kept = { id: string; jobId: string; cwd: string; name: string; nameSource: string; startedAt: number; state: string; branch?: string; role?: AgentRole; coder?: HookedId; isHidden?: boolean; isReadOnly?: boolean }

export type Past = {
  id: string
  jobId: string
  title: string
  repo: string
  worktree: string
  branch: string
  ticket: string
  cwd: string
  prompt: string
  startedAt: number
  endedAt: number
  how: How
  kind: PastKind
  role: AgentRole | null
  coder?: HookedId
  hasFolder: boolean
}

type Store = { v: 1; agents: Record<string, Kept> }

const KEY = /\b([A-Z][A-Z0-9_]+-\d+)\b/
const TICKET_LINE = /^Ticket: ([A-Z][A-Z0-9_]+-\d+)\b/m
const BROWSE = /\/browse\/([A-Z][A-Z0-9_]+-\d+)\b/

export function ticketOf(said: string, worktree: string, branch: string): string {
  return said.match(TICKET_LINE)?.[1] ?? said.match(BROWSE)?.[1] ?? worktree.match(KEY)?.[1] ?? branch.match(KEY)?.[1] ?? ''
}

export function kindOf(said: string): PastKind {
  if (startedToWatch(said)) return PastKind.Monitor
  if (startedToDraft(said)) return PastKind.Drafter
  return PastKind.Agent
}

export function howOf(state: string): How {
  if (state === 'done') return How.Finished
  if (state === 'failed') return How.Failed
  return How.Closed
}

function parse(v: unknown): Store {
  const agents: Record<string, Kept> = {}
  const raw = isRecord(v) && isRecord(v.agents) ? v.agents : {}
  for (const [id, e] of Object.entries(raw)) {
    if (!isRecord(e) || !str(e.cwd)) continue
    agents[id] = { id, jobId: str(e.jobId), cwd: str(e.cwd), name: str(e.name), nameSource: str(e.nameSource), startedAt: num(e.startedAt), state: str(e.state), ...(str(e.branch) ? { branch: str(e.branch) } : {}), ...(isAgentRole(e.role) ? { role: e.role } : {}), ...(isHooked(e.coder) ? { coder: e.coder } : {}), ...(e.isHidden === true ? { isHidden: true } : {}), ...(e.isReadOnly === true ? { isReadOnly: true } : {}) }
  }
  return { v: 1, agents }
}

const same = (a: Kept, b: Kept): boolean => a.jobId === b.jobId && a.cwd === b.cwd && a.name === b.name && a.nameSource === b.nameSource && a.startedAt === b.startedAt && a.state === b.state && a.branch === b.branch && a.role === b.role && a.coder === b.coder && a.isHidden === b.isHidden && a.isReadOnly === b.isReadOnly

export type HistoryWorld = { file: string; projects: string; log: Pick<Logger, 'warn' | 'info'>; now?: () => number; roles?: JobRoles; readOnly?: JobReadOnly }

export type History = {
  record(jobs: readonly Job[]): void
  list(onBoard: ReadonlySet<string>): Past[]
  readAhead(onBoard: ReadonlySet<string>): Promise<void>
  among(ids: readonly string[], onBoard: ReadonlySet<string>): Past[]
  find(id: string, onBoard: ReadonlySet<string>): Past | undefined
  hide(id: string): boolean
  isReadOnly(id: string): boolean
  version(): string
}

type Seen = { at: number; past: Past }

const LOOK_AGAIN_MS = 3600_000

export function history(w: HistoryWorld): History {
  const read = (): Store => readStateFile({ file: w.file, parse, log: w.log, unreadable: 'history unreadable' })
  let listed: Set<string> | null = null
  const seen = new Map<string, Seen>()
  const lost = new Map<string, number>()
  const now = w.now ?? Date.now
  const isLost = (id: string): boolean => Math.abs(now() - (lost.get(id) ?? Number.NEGATIVE_INFINITY)) < LOOK_AGAIN_MS

  function merge(s: Store, jobs: readonly Job[]): boolean {
    let changed = false
    for (const j of jobs) {
      const had = s.agents[j.sessionId]
      const live = !isFinished(j) && j.live
      if (live) lost.delete(j.sessionId)
      if (had ? had.jobId !== j.id && had.startedAt > j.startedAt : isLost(j.sessionId)) continue
      const role = w.roles?.(j.id) ?? had?.role
      const isReadOnly = w.readOnly?.(j.id) ?? had?.isReadOnly
      const next: Kept = { id: j.sessionId, jobId: j.id, cwd: j.cwd, name: j.name, nameSource: j.nameSource, startedAt: j.startedAt, state: j.state, ...(j.branch ? { branch: j.branch } : {}), ...(role ? { role } : {}), ...(j.coder ? { coder: j.coder } : {}), ...(had?.isHidden && !live ? { isHidden: true } : {}), ...(isReadOnly ? { isReadOnly: true } : {}) }
      if (!next.cwd || (had && same(had, next))) continue
      s.agents[j.sessionId] = next
      changed = true
    }
    return changed
  }

  function record(jobs: readonly Job[]): void {
    listed = new Set(jobs.map(j => j.sessionId))
    if (!merge(read(), jobs)) return
    withFileLock(w.file, () => {
      const s = read()
      if (merge(s, jobs)) writeStateFile(w.file, s)
    })
  }

  const isPast = (k: Kept, onBoard: ReadonlySet<string>): boolean => !onBoard.has(k.id) && (isFinished(k) || k.state === 'failed' || (listed !== null && !listed.has(k.id)))

  const transcriptOf = (k: Kept): string | null => findTranscript(w.projects, { sessionId: k.id, cwd: k.cwd, coder: k.coder })

  function pastOf(k: Kept): Past | null {
    const path = transcriptOf(k)
    if (!path) return null
    const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0
    const cached = seen.get(k.id)
    if (cached?.past && cached.at === at && cached.past.jobId === k.jobId && cached.past.how === howOf(k.state)) return { ...cached.past, hasFolder: existsSync(k.cwd) }
    const { head } = headOf(path, k.coder)
    const past = toPast(k, head, at)
    seen.set(k.id, { at, past })
    return past
  }

  const listable = (s: Store, onBoard: ReadonlySet<string>): Kept[] => Object.values(s.agents).filter(k => !k.isHidden && !isHiddenRole(k.role) && isPast(k, onBoard))

  async function readAhead(onBoard: ReadonlySet<string>): Promise<void> {
    for (const k of listable(read(), onBoard)) {
      pastOf(k)
      await othersTurn()
    }
  }

  function list(onBoard: ReadonlySet<string>): Past[] {
    const out: Past[] = []
    const gone: string[] = []
    for (const k of listable(read(), onBoard)) {
      const p = pastOf(k)
      if (p) out.push(p)
      else gone.push(k.id)
    }
    if (gone.length) drop(gone)
    return out.sort((a, b) => b.endedAt - a.endedAt)
  }

  function drop(ids: string[]): void {
    withFileLock(w.file, () => {
      const s = read()
      for (const id of ids) {
        const k = Object.hasOwn(s.agents, id) ? s.agents[id] : undefined
        if (k && transcriptOf(k)) continue
        delete s.agents[id]
        seen.delete(id)
        lost.set(id, now())
      }
      writeStateFile(w.file, s)
    })
    w.log.info('history entries dropped', { n: ids.length, ids })
  }

  function find(id: string, onBoard: ReadonlySet<string>): Past | undefined {
    const { agents } = read()
    const k = Object.hasOwn(agents, id) ? agents[id] : undefined
    if (!k || k.isHidden || isHiddenRole(k.role) || !isPast(k, onBoard)) return undefined
    return pastOf(k) ?? undefined
  }

  function among(ids: readonly string[], onBoard: ReadonlySet<string>): Past[] {
    return [...new Set(ids)].flatMap(id => find(id, onBoard) ?? []).sort((a, b) => b.endedAt - a.endedAt)
  }

  function hide(id: string): boolean {
    return withFileLock(w.file, () => {
      const s = read()
      const k = Object.hasOwn(s.agents, id) ? s.agents[id] : undefined
      if (!k) return false
      s.agents[id] = { ...k, isHidden: true }
      writeStateFile(w.file, s)
      return true
    })
  }

  function isReadOnly(id: string): boolean {
    const { agents } = read()
    const k = Object.hasOwn(agents, id) ? agents[id] : undefined
    return k !== undefined && (k.isReadOnly ?? w.readOnly?.(k.jobId) ?? false)
  }

  const version = (): string => `${stateVersion(w.file)}:${listed?.size ?? -1}`

  return { record, list, readAhead, among, find, hide, isReadOnly, version }
}

function toPast(k: Kept, head: Head | null, endedAt: number): Past {
  const { repo, worktree } = repoOf(k.cwd)
  const branch = k.branch || head?.branch || ''
  return {
    id: k.id,
    jobId: k.jobId,
    title: jobTitle(k, head, repo),
    repo,
    worktree,
    branch,
    ticket: ticketOf(head?.said ?? '', worktree, branch),
    cwd: k.cwd,
    prompt: head?.prompt ?? '',
    startedAt: k.startedAt,
    endedAt: endedAt || k.startedAt,
    how: howOf(k.state),
    kind: kindOf(head?.said ?? ''),
    role: roleOf(k.role, head?.said),
    ...(k.coder ? { coder: k.coder } : {}),
    hasFolder: existsSync(k.cwd),
  }
}

export const projectsOf = (claudeDir: string): string => join(claudeDir, 'projects')

export type PastPage = { agents: Past[]; total: number; helpers: number }

export function pastPage(found: readonly Past[], o: { hasHelpers: boolean; limit: number }): PastPage {
  const all = o.hasHelpers ? found : found.filter(p => p.kind === PastKind.Agent)
  return { agents: all.slice(0, o.limit), total: all.length, helpers: found.filter(p => p.kind !== PastKind.Agent).length }
}

export const matches = (p: Past, q: string): boolean => holds(q, [p.title, p.repo, p.worktree, p.branch, p.ticket])
