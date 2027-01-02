import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { settledIn, withProposalLock, withTries } from '../../agents/proposals.ts'
import type { LinkedPr, Opened, Opener } from '../../clients/forge/opened.ts'
import { parsePrUrl } from '../../core/forge.ts'
import { type JsonRead, type JsonRecord, isRecord, rec, records } from '../../core/json.ts'
import { type Logger, warnOnce } from '../../core/log.ts'
import { STATE } from '../../core/paths.ts'
import { prLabel, sameUrl } from '../../core/pr-label.ts'
import { type Folder, hasStateFile, mayReadLater, readStateFile, stateFolder, stateVersion, withFileLock } from '../../core/state-file.ts'
import { plainBody } from './retract.ts'
import { Outcome, type SettledApproval, type Tried, entryFrom, recordFrom, settleTries, triesOf } from './tries.ts'
import type { Stored } from './types.ts'

export const OLD_HISTORY = join(STATE, 'approval-history.json')
const MOST_LISTED = 5000
const AGAIN_MS = 60_000
const JSON_END = '.json'
const FILE_ID = /^[A-Za-z0-9_-]{1,100}$/

type Row = Omit<SettledApproval, 'body' | 'postedBody' | 'thread' | 'commits'> & { keys: string[]; tie: number; n: number; name: string; from: Source }
type Source = { folder: () => Folder; version: string; againAt: number; files: Map<string, { version: string; rows: Row[] }> }

const nameOf = (id: string): string => `${FILE_ID.test(id) ? id : `x-${createHash('sha256').update(id).digest('hex').slice(0, 32)}`}${JSON_END}`
const keyOf = (e: Pick<SettledApproval, 'id' | 'settledAt' | 'outcome'>): string => JSON.stringify([e.id, e.settledAt, e.outcome])

const matchesRow = ({ id, title, message, outcome, work: w }: Row, q: string): boolean =>
  id === q || [title, message, outcome, w.repo, w.mr?.ref, w.mr && `${prLabel(w.mr.ref)} ${w.mr.title}`, w.ticket, w.branch, w.agent].some(s => s?.toLowerCase().includes(q))
const holdsText = (v: JsonRecord, q: string): boolean => [v.body, ...records(v.commits).map(c => c.subject)].some(s => typeof s === 'string' && s.toLowerCase().includes(q))

function workKeys({ work: w, agentId }: SettledApproval): string[] {
  const keys = [w.mr && `mr:${w.mr.ref}`, w.branch && `branch:${w.branch}`].filter(Boolean)
  const all = keys.length ? keys : [w.ticket ? `ticket:${w.ticket}` : `agent:${agentId ?? ''}`]
  return all.map(k => `${w.repo}/${k}`)
}

function wholeWork(found: readonly Row[], limit: number): Row[] {
  const seen = new Set<string>()
  return found.filter((e, i) => {
    if (i >= limit && !e.keys.some(k => seen.has(k))) return false
    for (const k of e.keys) seen.add(k)
    return true
  })
}

type Opening = Row & { agentId: string }
const didOpen = (e: Row): e is Opening => e.kind === 'open' && e.outcome === Outcome.Done && Boolean(e.agentId && e.url)

function grouped<T>(all: readonly Row[], of: (e: Row) => [key: string, value: T] | null): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const e of all) {
    const found = of(e)
    if (!found) continue
    const had = out.get(found[0])
    if (had) had.push(found[1])
    else out.set(found[0], [found[1]])
  }
  return out
}

const openedIn = (all: readonly Row[]) => grouped<Opened>(all, e => (didOpen(e) ? [e.agentId, { url: e.url, ticket: e.work.ticket, at: e.settledAt }] : null))
const openersIn = (all: readonly Row[]) => grouped<Opener>(all, e => (didOpen(e) ? [sameUrl(e.url), { session: e.agentId, agent: e.work.agent, ticket: e.work.ticket, title: e.work.mr?.title ?? '' }] : null))
const linkedIn = (all: readonly Row[]) =>
  grouped<LinkedPr>(all, e => {
    if (!e.agentId || e.outcome !== Outcome.Done || (e.kind !== 'open' && e.kind !== 'push')) return null
    const url = e.work.mr?.url || (e.kind === 'open' ? e.url : '')
    return url ? [e.agentId, { url, ticket: e.work.ticket, title: e.work.mr?.title ?? '' }] : null
  })

function prKey(url: string): string {
  const pr = parsePrUrl(url)
  return pr ? `${pr.repo.host}/${pr.repo.project}/${pr.number}`.toLowerCase() : ''
}

const newestFirst = (a: Row, b: Row): number => b.settledAt - a.settledAt || b.tie - a.tie || (a.id < b.id ? 1 : a.id > b.id ? -1 : b.n - a.n)

function rowOf({ entry, tie }: Tried, n: number, name: string, from: Source): Row {
  const { body: _body, postedBody: _posted, thread: _thread, commits: _commits, ...rest } = entry
  return { ...rest, keys: workKeys(entry), tie, n, name, from }
}

const shownIn = (rows: readonly Row[]): string[] => rows.map(({ from: _, ...row }) => JSON.stringify(row))

function pageFrom(found: readonly Row[], before: string): readonly Row[] {
  const colon = before.lastIndexOf(':')
  const [id, at] = [before.slice(0, colon), Number(before.slice(colon + 1))]
  const i = found.findIndex(e => e.settledAt === at && e.id === id)
  return i >= 0 ? found.slice(i + 1) : found.filter(e => e.settledAt < at)
}

type HistoryWorld = { dir: string; old: string; log: Logger; now?: () => number; tryOf?: (p: Stored) => SettledApproval | null }
type Held = { all: Row[]; opened: Map<string, Opened[]>; openers: Map<string, Opener[]>; linked: Map<string, LinkedPr[]> }
type Asked = { q?: string; limit?: number; isWhole?: boolean; agentId?: string | readonly string[]; before?: string }

export type ApprovalHistory = {
  list: (asked?: Asked) => { approvals: SettledApproval[]; total: number }
  openedBy: (session: string) => readonly Opened[]
  openersOf: (url: string) => readonly Opener[]
  linkedTo: (session: string) => readonly LinkedPr[]
  postedOn: (url: string) => ReadonlySet<string>
  version: () => string
}

export function approvalHistory({ dir, old, log, now = Date.now, tryOf = () => null }: HistoryWorld): ApprovalHistory {
  const sourceAt = (path: string): Source => ({ folder: () => stateFolder(path, { pretty: true }), version: '', againAt: 0, files: new Map() })
  const open = sourceAt(dir)
  const settled = sourceAt(settledIn(dir))
  const started = now().toString(36)
  let changes = 0
  let held: Held = { all: [], opened: new Map(), openers: new Map(), linked: new Map() }
  let moved = ''
  let moveAgainAt = 0
  let isLater = false

  function recordAt(from: Source, name: string): JsonRead {
    try {
      const r = from.folder().read(name)
      if (!r.found && !r.missing) warnOnce(log, 'settled approval unreadable', r.err, { name })
      return r
    } catch (err) {
      warnOnce(log, 'settled approval unreadable', err, { name })
      return { found: false, missing: false, err }
    }
  }
  const triesAt = (from: Source, name: string): Tried[] => {
    const r = recordAt(from, name)
    return r.found && isRecord(r.value) ? triesOf(r.value as Stored) : []
  }

  function readAgain(from: Source): { gone: Row[]; came: Row[] } | null {
    const version = from.folder().version()
    if (version === from.version && now() < from.againAt) return null
    from.version = version
    from.againAt = Number.POSITIVE_INFINITY
    const again = (): void => void (from.againAt = now() + AGAIN_MS)
    let there = new Map([...from.files].map(([name, f]) => [name, f.version]))
    try {
      there = from.folder().versions()
    } catch (err) {
      warnOnce(log, 'settled approvals unreadable', err, { from: from === open ? 'open' : 'settled' })
      again()
    }
    const gone: Row[] = []
    const came: Row[] = []
    for (const [name, had] of from.files) {
      if (there.has(name)) continue
      gone.push(...had.rows)
      from.files.delete(name)
    }
    for (const [name, v] of there) {
      const had = from.files.get(name)
      if (had?.version === v || !name.endsWith(JSON_END)) continue
      const r = recordAt(from, name)
      if (!r.found) {
        again()
        continue
      }
      const rows = isRecord(r.value) ? triesOf(r.value as Stored).map((tried, n) => rowOf(tried, n, name, from)) : []
      gone.push(...(had?.rows ?? []))
      came.push(...rows)
      from.files.set(name, { version: v, rows })
    }
    return { gone, came }
  }

  function takeIn(): void {
    const read = [open, settled].flatMap(from => readAgain(from) ?? [])
    const gone = read.flatMap(r => r.gone)
    const came = read.flatMap(r => r.came)
    if (!gone.length && !came.length) return
    const kept = [...settled.files].filter(([name]) => !open.files.get(name)?.rows.length)
    const all = [...open.files, ...kept].flatMap(([, f]) => f.rows).sort(newestFirst)
    held = { all, opened: openedIn(all), openers: openersIn(all), linked: linkedIn(all) }
    if (shownIn(gone).sort().join() !== shownIn(came).sort().join()) changes++
  }

  function addTries(name: string, entries: readonly (SettledApproval & { tie?: number })[]): void {
    const add = (from: Source): boolean => {
      const r = from.folder().read(name)
      if (!r.found && !r.missing) throw r.err
      if (from === open && !(r.found && isRecord(r.value))) return false
      const p: Stored = withTries(r.found && isRecord(r.value) ? (r.value as Stored) : recordFrom(entries[0]), entries)
      settleTries(p)
      from.folder().write(name, p)
      return true
    }
    const isOpen = open.files.has(name) && withProposalLock(dir, name.slice(0, -JSON_END.length), () => add(open))
    if (!isOpen) add(settled)
  }

  function moveEach(byName: ReadonlyMap<string, readonly (SettledApproval & { tie?: number })[]>): boolean {
    let isAll = true
    for (const [name, entries] of byName)
      try {
        addTries(name, entries)
      } catch (err) {
        isAll = false
        warnOnce(log, 'settled approval not moved', err, { name })
      }
    return isAll
  }

  function inOrder(entries: readonly SettledApproval[]): (SettledApproval & { tie?: number })[] {
    const ties = new Map<number, number>()
    for (const e of entries) ties.set(e.settledAt, (ties.get(e.settledAt) ?? 0) + 1)
    return entries.map(e => {
      const left = ties.get(e.settledAt) ?? 1
      ties.set(e.settledAt, left - 1)
      return left > 1 ? { ...e, tie: left - 1 } : e
    })
  }

  function firstTries(): SettledApproval[] {
    if (hasStateFile(old)) return []
    return [...open.files].flatMap(([name, { rows }]) => {
      const r = rows.length ? null : recordAt(open, name)
      return r?.found && isRecord(r.value) ? (tryOf(r.value as Stored) ?? []) : []
    })
  }

  function moveOld(): void {
    const version = `${stateVersion(old)} `
    if (moved === version || now() < moveAgainAt) return
    const started = performance.now()
    try {
      const parse = (v: unknown): SettledApproval[] => records(rec(v).approvals).flatMap(entryFrom)
      const entries = readStateFile({ file: old, parse, ...(isLater ? {} : { log }), unreadable: 'approval history unreadable' })
      isLater = mayReadLater(old)
      const known = new Set(held.all.map(keyOf))
      const missing = [...inOrder(entries), ...firstTries()].filter(e => !known.has(keyOf(e)))
      const byName = Map.groupBy(missing, e => nameOf(e.id))
      let isAll = true
      if (byName.size) {
        isAll = withFileLock(old, () => moveEach(byName))
        log.info('approval history moved', { n: missing.length, isAll, ms: Math.round(performance.now() - started) })
      }
      if (isLater || !isAll) moveAgainAt = now() + AGAIN_MS
      else moved = version
    } catch (err) {
      moveAgainAt = now() + AGAIN_MS
      log.error('approval history not moved', { path: old, err })
    }
  }

  function current(): Held {
    takeIn()
    moveOld()
    takeIn()
    return held
  }

  function matchesText(row: Row, q: string): boolean {
    const r = recordAt(row.from, row.name)
    if (!r.found || !isRecord(r.value) || ![r.value, ...records(r.value.tries)].some(v => holdsText(v, q))) return false
    const entry = triesOf(r.value as Stored)[row.n]?.entry
    return entry !== undefined && holdsText(entry, q)
  }

  const wholeOf = (rows: readonly Row[]): SettledApproval[] => {
    const read = new Map<string, Tried[]>()
    return rows.flatMap(({ from, name, n }) => {
      let tries = read.get(name)
      if (!tries) {
        tries = triesAt(from, name)
        read.set(name, tries)
      }
      return tries[n]?.entry ?? []
    })
  }

  return {
    list: ({ q = '', limit = MOST_LISTED, isWhole = false, agentId, before } = {}) => {
      const needle = q.trim().toLowerCase()
      const mine = current().all.filter(e => agentId === undefined || [agentId].flat().includes(e.agentId ?? ''))
      const found = needle ? mine.filter(e => matchesRow(e, needle) || matchesText(e, needle)) : mine
      const page = before === undefined ? found : pageFrom(found, before)
      return { approvals: wholeOf(isWhole ? wholeWork(page, limit) : page.slice(0, limit)), total: found.length }
    },
    openedBy: session => current().opened.get(session) ?? [],
    openersOf: url => current().openers.get(sameUrl(url)) ?? [],
    linkedTo: session => current().linked.get(session) ?? [],
    postedOn: url => {
      const key = prKey(url)
      const posted = key ? current().all.filter(e => e.kind === 'comment' && e.outcome === Outcome.Done && prKey(e.url) === key) : []
      return new Set(wholeOf(posted).map(e => plainBody(e.postedBody ?? e.body)))
    },
    version: () => {
      current()
      return `${started}:${changes}`
    },
  }
}
