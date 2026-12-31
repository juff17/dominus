import { ForgeId, failure, quote } from '../../core/forge.ts'
import { isRecord, rec, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import type { HostResult, Pr } from '../../clients/forge/prs.ts'
import { sameUrl } from './rows.ts'

export type MergedPr = { forge: ForgeId; host: string; repo: string; number: number; url: string; head: string }
export const PrState = { Merged: 'merged', Closed: 'closed', Open: 'open' } as const
export type PrState = (typeof PrState)[keyof typeof PrState]
export type GonePr = { pr: MergedPr; state: Exclude<PrState, 'open'> }

export type MergesWorld = {
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
  file: string
  now: () => number
}

export const MOST_TRIES = 5
export const ASK_OPEN_MS = 10 * 60_000
export const KEEP_OPEN_MS = 30 * 24 * 3600_000
export const MOST_AWAY = 50

export const statePath = (pr: Pick<MergedPr, 'forge' | 'repo' | 'number'>): string =>
  pr.forge === ForgeId.Gl ? `projects/${quote(pr.repo)}/merge_requests/${pr.number}` : `repos/${pr.repo}/pulls/${pr.number}`

export function stateOf(forge: ForgeId, answer: unknown): PrState {
  const a = rec(answer)
  if (forge === ForgeId.Gl) {
    const s = str(a.state)
    return s === 'merged' ? PrState.Merged : s === 'closed' ? PrState.Closed : PrState.Open
  }
  if (a.merged === true || str(a.merged_at)) return PrState.Merged
  return str(a.state) === 'closed' ? PrState.Closed : PrState.Open
}

const hostKey = (h: Pick<HostResult, 'forge' | 'host'>): string => `${h.forge} ${h.host.toLowerCase()}`
const asMerged = (p: Pr): MergedPr => ({ forge: p.forge, host: p.host, repo: p.repo, number: p.number, url: p.url, head: p.head })

const isMergedPr = (v: unknown): v is MergedPr =>
  isRecord(v) && (v.forge === 'gh' || v.forge === 'gl') && ['host', 'repo', 'url', 'head'].every(k => typeof v[k] === 'string') && typeof v.number === 'number'

type SeenPr = MergedPr & { awaySince?: number }
type Away = { pr: SeenPr; since: number; tries: number; askAt: number }
type OpenHost = { forge: ForgeId; host: string; prs: SeenPr[] }

const isOpenHost = (v: unknown): v is OpenHost => isRecord(v) && (v.forge === 'gh' || v.forge === 'gl') && typeof v.host === 'string' && Array.isArray(v.prs)

const parseOpen = (v: unknown): OpenHost[] => {
  const hosts = rec(v).hosts
  return Array.isArray(hosts) ? hosts.filter(isOpenHost).map(h => ({ ...h, prs: h.prs.filter(isMergedPr) })) : []
}

export type Merges = {
  seen: (hosts: readonly HostResult[]) => Promise<GonePr[]>
  save: () => void
}

export function mergeWatch(w: MergesWorld): Merges {
  const saved = readStateFile({ file: w.file, parse: parseOpen, log: w.log, unreadable: 'open prs file unreadable' })
  const open = new Map(saved.map(h => [hostKey(h), { forge: h.forge, host: h.host, prs: new Map<string, SeenPr>(h.prs.map(p => [sameUrl(p.url), p])) }]))
  let said = ''
  const away = new Map<string, Away>()

  async function confirm(pr: MergedPr): Promise<PrState | null> {
    try {
      return stateOf(pr.forge, await w.call(pr.forge, pr.host, statePath(pr)))
    } catch (err) {
      const { why, err: message, fields } = failure(err)
      w.log.warn('pr state not read', { id: pr.url, why, err: message, ...fields })
      return null
    }
  }

  function dropOld(now: number): void {
    const byAge = [...away].sort(([, a], [, b]) => b.since - a.since)
    for (const [i, [url, a]] of byAge.entries()) if (i >= MOST_AWAY || now - a.since > KEEP_OPEN_MS) away.delete(url)
  }

  return {
    seen: async hosts => {
      const at = w.now()
      const read = new Set<string>()
      for (const h of hosts) {
        if (!h.ok) continue
        const key = hostKey(h)
        read.add(key)
        const now = new Map(h.prs.map(p => [sameUrl(p.url), asMerged(p)]))
        const had = open.get(key)?.prs
        open.set(key, { forge: h.forge, host: h.host, prs: now })
        for (const url of now.keys()) away.delete(url)
        if (!had) continue
        for (const [url, pr] of had) if (!now.has(url) && !away.has(url)) away.set(url, { pr, since: pr.awaySince ?? at, tries: 0, askAt: at })
      }
      const due = [...away].filter(([, a]) => read.has(hostKey(a.pr)) && at >= a.askAt)
      const states = await pool(due, 4, ([, a]) => confirm(a.pr))
      const ended: GonePr[] = []
      due.forEach(([url, a], i) => {
        const state = states[i]
        if (state === PrState.Open) {
          away.set(url, { ...a, tries: 0, askAt: at + ASK_OPEN_MS })
          w.log.debug('pr left the list', { id: a.pr.url, state })
          return
        }
        if (state === null && a.tries + 1 < MOST_TRIES) {
          away.set(url, { ...a, tries: a.tries + 1 })
          return
        }
        away.delete(url)
        if (state === null) w.log.warn('pr state given up', { id: a.pr.url, tries: a.tries + 1 })
        else {
          w.log.debug('pr left the list', { id: a.pr.url, state })
          ended.push({ pr: a.pr, state })
        }
      })
      dropOld(at)
      return ended
    },
    save: () => {
      const asking = [...away.values()].map((a): SeenPr => ({ ...a.pr, awaySince: a.since }))
      const hosts = [...open].map(([key, h]) => ({ forge: h.forge, host: h.host, prs: [...h.prs.values(), ...asking.filter(p => hostKey(p) === key)] }))
      const next = JSON.stringify(hosts)
      if (next === said) return
      try {
        writeStateFile(w.file, { v: 1, hosts })
        said = next
      } catch (err) {
        w.log.warn('open prs file not written', { path: w.file, err: errorMessage(err) })
      }
    },
  }
}
