import { type Agent, MonitorState } from '../agents/classify.ts'
import { type ForgeId, failure } from '../core/forge.ts'
import { num, rec, records, str } from '../core/json.ts'
import type { Logger } from '../core/log.ts'
import { prRef, sameUrl } from '../core/pr-label.ts'
import { pool } from '../core/proc.ts'
import { readStateFile, withFileLock, writeStateFile } from '../core/state-file.ts'
import type { LinkedPr } from './approval-history.ts'
import { FamilyState, type KeptPr, Part } from './monitors/families.ts'
import type { HostResult } from './monitors/forge.ts'
import { PrState, stateOf, statePath } from './monitors/merges.ts'
import { monitorUrl, parsePrUrl } from './monitors/rows.ts'
import type { Snapshot } from './snapshot.ts'

export type KeptMonitor = { description: string; kind: string; url: string; startedAt: number }
export type SessionLinks = { prs: KeptPr[]; tickets: string[]; monitors: KeptMonitor[] }
type Entry = SessionLinks & { at: number }

export const NO_LINKS: SessionLinks = { prs: [], tickets: [], monitors: [] }
export const MOST_SESSIONS = 3000
export const MOST_MONITORS = 5
const MOST_LINKS = 50
const MAX_TEXT = 300
export const ASK_AGAIN_MS = 10 * 60_000

const TICKET = /^[A-Z][A-Z0-9_]+-\d+$/
const PARTS: readonly Part[] = Object.values(Part)
const STATES: readonly FamilyState[] = Object.values(FamilyState)
const isSettled = (s: FamilyState): boolean => s === FamilyState.Merged || s === FamilyState.Closed

export function keptPr(url: string, title: string, part: Part, state: FamilyState = FamilyState.Unknown): KeptPr[] {
  const pr = parsePrUrl(url)
  return pr ? [{ ...pr, url, title: title.slice(0, MAX_TEXT), ref: prRef(pr.forge, pr.number), part, state }] : []
}

function mergedPr(had: KeptPr, next: KeptPr): KeptPr {
  const part = PARTS.indexOf(next.part) < PARTS.indexOf(had.part) ? next.part : had.part
  return { ...had, title: next.title || had.title, part, state: next.state === FamilyState.Unknown ? had.state : next.state }
}

export function mergedLinks(had: SessionLinks, more: Partial<SessionLinks>): SessionLinks {
  const prs = new Map(had.prs.map(p => [sameUrl(p.url), p]))
  for (const p of more.prs ?? []) {
    const key = sameUrl(p.url)
    const old = prs.get(key)
    prs.set(key, old ? mergedPr(old, p) : p)
  }
  const monitors = new Map(had.monitors.map(m => [m.description, m]))
  for (const m of more.monitors ?? []) if ((monitors.get(m.description)?.startedAt ?? -1) < m.startedAt) monitors.set(m.description, m)
  return {
    prs: [...prs.values()].slice(-MOST_LINKS),
    tickets: [...new Set([...had.tickets, ...(more.tickets ?? [])])].slice(-MOST_LINKS),
    monitors: [...monitors.values()].sort((a, b) => a.startedAt - b.startedAt).slice(-MOST_MONITORS),
  }
}

export function withApproved(kept: SessionLinks, linked: readonly LinkedPr[]): SessionLinks {
  if (!linked.length) return kept
  return mergedLinks({ prs: linked.flatMap(l => keptPr(l.url, l.title, Part.Author)), tickets: linked.map(l => l.ticket).filter(Boolean), monitors: [] }, kept)
}

type Armed = { description: string; kind: string; command: string; startedAt: number }

export function monitorLinks(monitors: readonly Armed[], prompt: string): Pick<SessionLinks, 'prs' | 'monitors'> {
  const kept = monitors.map((m): KeptMonitor => ({ description: m.description.slice(0, MAX_TEXT), kind: m.kind, url: monitorUrl({ ...m, agent: { prompt } }), startedAt: m.startedAt }))
  return { monitors: kept, prs: kept.flatMap(m => keptPr(m.url, '', Part.Watcher)) }
}

export function linksIn(s: Pick<Snapshot, 'agents' | 'families'>): Map<string, SessionLinks> {
  const out = new Map<string, SessionLinks>()
  for (const a of s.agents) {
    const { monitors } = monitorLinks(a.monitors.filter(m => m.state !== MonitorState.Ended), a.prompt)
    out.set(a.id, { prs: [], tickets: a.tickets, monitors })
  }
  for (const f of s.families)
    for (const a of f.agents) {
      const own = out.get(a.id)
      if (own) own.prs.push(...keptPr(f.url, f.title, a.part, f.state))
    }
  return out
}

const oneOf = <T extends string>(all: readonly T[], v: unknown, or: T): T => all.find(x => x === v) ?? or

function parse(v: unknown): Map<string, Entry> {
  return new Map(
    Object.entries(rec(rec(v).sessions)).map(([id, raw]): [string, Entry] => {
      const e = rec(raw)
      return [
        id,
        {
          at: num(e.at),
          prs: records(e.prs).flatMap(p => keptPr(str(p.url), str(p.title), oneOf(PARTS, p.part, Part.Author), oneOf(STATES, p.state, FamilyState.Unknown))),
          tickets: (Array.isArray(e.tickets) ? e.tickets : []).filter((t): t is string => typeof t === 'string' && TICKET.test(t)),
          monitors: records(e.monitors).map(m => ({ description: str(m.description), kind: str(m.kind), url: str(m.url), startedAt: num(m.startedAt) })),
        },
      ]
    }),
  )
}

const saved = ({ prs, tickets, monitors, at }: Entry) => ({ at, prs: prs.map(({ url, title, part, state }) => ({ url, title, part, state })), tickets, monitors })

type LinksWorld = {
  file: string
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
  now: () => number
}

export type SessionLinkStore = {
  of: (id: string) => SessionLinks | undefined
  add: (found: ReadonlyMap<string, Partial<SessionLinks>>) => boolean
  settle: (hosts: readonly HostResult[], live: ReadonlySet<string>) => Promise<boolean>
  version: () => number
}

export function sessionLinkStore(w: LinksWorld): SessionLinkStore {
  const read = () => readStateFile({ file: w.file, parse, log: w.log, unreadable: 'session links unreadable' })
  const sessions = read()
  const asked = new Map<string, number>()
  let version = 0

  function save(): void {
    version++
    withFileLock(w.file, () => {
      for (const [id, e] of read()) if (!sessions.has(id)) sessions.set(id, e)
      const newest = [...sessions].sort(([, a], [, b]) => b.at - a.at)
      for (const [id] of newest.slice(MOST_SESSIONS)) sessions.delete(id)
      writeStateFile(w.file, { v: 1, sessions: Object.fromEntries(newest.slice(0, MOST_SESSIONS).map(([id, e]) => [id, saved(e)])) })
    })
  }

  function add(found: ReadonlyMap<string, Partial<SessionLinks>>): boolean {
    let changed = false
    for (const [id, more] of found) {
      const had = sessions.get(id)
      if (!had && !more.prs?.length && !more.tickets?.length && !more.monitors?.length) continue
      const next = mergedLinks(had ?? NO_LINKS, more)
      if (had && JSON.stringify(next) === JSON.stringify(mergedLinks(had, {}))) continue
      sessions.set(id, { ...next, at: w.now() })
      changed = true
    }
    if (changed) save()
    return changed
  }

  function unsettled(hosts: readonly HostResult[], live: ReadonlySet<string>): Map<string, KeptPr> {
    const listed = new Set(hosts.flatMap(h => h.prs.map(p => sameUrl(p.url))))
    const read = new Set(hosts.filter(h => h.ok).map(h => `${h.forge} ${h.host.toLowerCase()}`))
    const out = new Map<string, KeptPr>()
    for (const [id, e] of sessions)
      for (const p of e.prs) {
        const url = sameUrl(p.url)
        if (isSettled(p.state) || (p.state === FamilyState.Unknown && !live.has(id))) continue
        if (listed.has(url) || asked.has(url) || !read.has(`${p.forge} ${p.host.toLowerCase()}`)) continue
        out.set(url, p)
      }
    return out
  }

  async function ask(p: KeptPr): Promise<PrState | null> {
    const started = w.now()
    try {
      const state = stateOf(p.forge, await w.call(p.forge, p.host, statePath(p)))
      w.log.debug('session pr state read', { id: p.url, state, ms: w.now() - started })
      return state
    } catch (err) {
      const { why, err: message } = failure(err)
      w.log.warn('session pr state not read', { id: p.url, why, err: message, ms: w.now() - started })
      return null
    }
  }

  async function settle(hosts: readonly HostResult[], live: ReadonlySet<string>): Promise<boolean> {
    const now = w.now()
    for (const [url, at] of asked) if (now - at > ASK_AGAIN_MS) asked.delete(url)
    const gone = [...unsettled(hosts, live)]
    if (!gone.length) return false
    for (const [url] of gone) asked.set(url, now)
    const states = new Map((await pool(gone, 4, async ([url, p]) => [url, await ask(p)] as const)).flatMap(([url, state]) => (state ? [[url, state]] : [])))
    let changed = false
    for (const [id, e] of sessions) {
      const prs = e.prs.map(p => {
        const state = states.get(sameUrl(p.url))
        if (!state) return p
        return { ...p, state: state === PrState.Open ? FamilyState.Unknown : state }
      })
      if (prs.every((p, i) => p.state === e.prs[i].state)) continue
      sessions.set(id, { ...e, prs })
      changed = true
    }
    if (changed) save()
    return changed
  }

  return { of: id => sessions.get(id), add, settle, version: () => version }
}

export const pastMonitors = (kept: SessionLinks, live: Pick<Agent, 'monitors'> | null): KeptMonitor[] => {
  const on = new Set((live?.monitors ?? []).filter(m => m.state !== MonitorState.Ended).map(m => m.description))
  return kept.monitors.filter(m => !m.url && !on.has(m.description)).reverse()
}
