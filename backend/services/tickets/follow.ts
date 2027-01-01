import type { ForgeCall } from '../../clients/forge/call.ts'
import { failure } from '../../core/forge.ts'
import type { Logger } from '../../core/log.ts'
import { pool } from '../../core/proc.ts'
import { steadyClock } from '../../core/steady.ts'
import type { Links } from './board.ts'
import { type Unmatched, branchPath, marksIn, unmatched, withMarks } from './past-prs.ts'
import { type TrailWorld, goneMarks, markLinks, settleMark } from './trail.ts'
import { sameUrl } from '../../core/pr-label.ts'
import { PrState, stateOf, statePath } from '../../clients/forge/pr-state.ts'

export const ASK_AGAIN_MS = 10 * 60_000

export type FollowWorld = {
  links: () => Record<string, Links>
  tickets: () => readonly string[]
  setLinks: (links: Record<string, Links>) => void
  trail: () => TrailWorld
  call: ForgeCall
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
  now: () => number
}

export type Follow = { step: () => Promise<boolean> }

export function followPrs(w: FollowWorld): Follow {
  const passed = steadyClock(w.now)
  const asked = new Map<string, number>()
  const lookedUp = new Set<string>()

  async function lookUp(u: Unmatched): Promise<boolean> {
    asked.set(u.id, passed())
    const started = w.now()
    try {
      const marks = (await Promise.all(u.places.map(async p => marksIn(p, u.branch, await w.call(p.forge, p.host, branchPath(p, u.branch)), w.now())))).flat()
      lookedUp.add(u.id)
      const found = withMarks(w.links(), u, marks)
      if (found) w.setLinks(found)
      w.log.info('ticket prs looked up', { id: u.key, role: u.role, branch: u.branch, n: marks.length, ms: w.now() - started })
      return !!found
    } catch (err) {
      const { why, err: message } = failure(err)
      w.log.warn('ticket prs not looked up', { id: u.key, role: u.role, branch: u.branch, why, err: message, ms: w.now() - started })
      return false
    }
  }

  return {
    step: async () => {
      const trail = w.trail()
      const marked = markLinks(w.links(), trail)
      if (marked) {
        w.setLinks(marked)
        w.log.debug('ticket prs matched', { n: Object.keys(marked).length })
      }
      let changed = !!marked
      const now = passed()
      for (const [url, at] of asked) if (now - at > ASK_AGAIN_MS) asked.delete(url)
      const missed = unmatched(w.links(), w.tickets(), trail).filter(u => !lookedUp.has(u.id) && !asked.has(u.id))
      if ((await pool(missed, 4, lookUp)).some(Boolean)) changed = true
      for (const m of goneMarks(w.links(), trail.hosts)) {
        const url = sameUrl(m.url)
        if (asked.has(url)) continue
        asked.set(url, now)
        const started = w.now()
        try {
          const state = stateOf(m.forge, await w.call(m.forge, m.host, statePath(m)))
          if (state === PrState.Open) {
            w.log.debug('ticket pr still open', { id: m.url, ms: w.now() - started })
            continue
          }
          const settled = settleMark(w.links(), m.url, state)
          if (settled) w.setLinks(settled)
          changed ||= !!settled
          w.log.info('ticket pr settled', { id: m.url, state, ms: w.now() - started })
        } catch (err) {
          const { why, err: message } = failure(err)
          w.log.warn('ticket pr state not read', { id: m.url, why, err: message, ms: w.now() - started })
        }
      }
      return changed
    },
  }
}
