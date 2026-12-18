import { ForgeId, failure, quote } from '../../core/forge.ts'
import { isRecord, rec, str } from '../../core/json.ts'
import { type Logger, errorMessage } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import { readStateFile, writeStateFile } from '../../core/state-file.ts'
import type { HostResult, Pr } from './forge.ts'
import { sameUrl } from './rows.ts'

export type MergedPr = { forge: ForgeId; host: string; repo: string; number: number; url: string; head: string }
export const PrState = { Merged: 'merged', Closed: 'closed', Open: 'open' } as const
export type PrState = (typeof PrState)[keyof typeof PrState]
export type GonePr = { pr: MergedPr; state: Exclude<PrState, 'open'> }

export type MergesWorld = {
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
  file: string
}

export const MOST_TRIES = 5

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

type OpenHost = { forge: ForgeId; host: string; prs: MergedPr[] }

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
  const open = new Map(saved.map(h => [hostKey(h), { forge: h.forge, host: h.host, prs: new Map(h.prs.map(p => [sameUrl(p.url), p])) }]))
  let said = ''
  const unsure = new Map<string, { pr: MergedPr; tries: number }>()

  async function confirm(pr: MergedPr): Promise<PrState | null> {
    try {
      return stateOf(pr.forge, await w.call(pr.forge, pr.host, statePath(pr)))
    } catch (err) {
      const { why, err: message, fields } = failure(err)
      w.log.warn('pr state not read', { id: pr.url, why, err: message, ...fields })
      return null
    }
  }

  return {
    seen: async hosts => {
      const gone: MergedPr[] = []
      for (const h of hosts) {
        if (!h.ok) continue
        const key = hostKey(h)
        const now = new Map(h.prs.map(p => [sameUrl(p.url), asMerged(p)]))
        const had = open.get(key)?.prs
        open.set(key, { forge: h.forge, host: h.host, prs: now })
        for (const url of now.keys()) unsure.delete(url)
        if (!had) continue
        for (const [url, p] of had) if (!now.has(url) && !unsure.has(url)) gone.push(p)
      }
      for (const [url, u] of unsure) {
        if (!gone.some(g => sameUrl(g.url) === url)) gone.push(u.pr)
      }
      if (!gone.length) return []
      const states = await pool(gone, 4, confirm)
      const ended: GonePr[] = []
      gone.forEach((pr, i) => {
        const url = sameUrl(pr.url)
        const state = states[i]
        if (state === null) {
          const tries = (unsure.get(url)?.tries ?? 0) + 1
          if (tries < MOST_TRIES) unsure.set(url, { pr, tries })
          else {
            unsure.delete(url)
            w.log.warn('pr state given up', { id: pr.url, tries })
          }
          return
        }
        unsure.delete(url)
        w.log.debug('pr left the list', { id: pr.url, state })
        if (state !== PrState.Open) ended.push({ pr, state })
      })
      return ended
    },
    save: () => {
      const asking = [...unsure.values()].map(u => u.pr)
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
