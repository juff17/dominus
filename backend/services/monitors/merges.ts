import { type ForgeId, failure, quote } from '../../core/forge.ts'
import { rec, str } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import type { HostResult, Pr } from './forge.ts'
import { sameUrl } from './rows.ts'

export type MergedPr = { forge: ForgeId; host: string; repo: string; number: number; url: string; head: string }
export type PrState = 'merged' | 'closed' | 'open'

export type MergesWorld = {
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
}

export const MOST_TRIES = 5

export const statePath = (pr: Pick<MergedPr, 'forge' | 'repo' | 'number'>): string =>
  pr.forge === 'gl' ? `projects/${quote(pr.repo)}/merge_requests/${pr.number}` : `repos/${pr.repo}/pulls/${pr.number}`

export function stateOf(forge: ForgeId, answer: unknown): PrState {
  const a = rec(answer)
  if (forge === 'gl') {
    const s = str(a.state)
    return s === 'merged' ? 'merged' : s === 'closed' ? 'closed' : 'open'
  }
  if (a.merged === true || str(a.merged_at)) return 'merged'
  return str(a.state) === 'closed' ? 'closed' : 'open'
}

const hostKey = (h: Pick<HostResult, 'forge' | 'host'>): string => `${h.forge} ${h.host.toLowerCase()}`
const asMerged = (p: Pr): MergedPr => ({ forge: p.forge, host: p.host, repo: p.repo, number: p.number, url: p.url, head: p.head })

export type Merges = { seen: (hosts: readonly HostResult[]) => Promise<MergedPr[]> }

export function mergeWatch(w: MergesWorld): Merges {
  const open = new Map<string, Map<string, Pr>>()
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
        const now = new Map(h.prs.map(p => [sameUrl(p.url), p]))
        const had = open.get(key)
        open.set(key, now)
        for (const url of now.keys()) unsure.delete(url)
        if (!had) continue
        for (const [url, p] of had) if (!now.has(url) && !unsure.has(url)) gone.push(asMerged(p))
      }
      for (const [url, u] of unsure) {
        if (!gone.some(g => sameUrl(g.url) === url)) gone.push(u.pr)
      }
      if (!gone.length) return []
      const states = await pool(gone, 4, confirm)
      const merged: MergedPr[] = []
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
        if (state === 'merged') merged.push(pr)
      })
      return merged
    },
  }
}
