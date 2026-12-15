import type { ForgeId } from '../../core/forge.ts'
import { failure } from '../../core/forge.ts'
import type { Logger } from '../../core/log.ts'
import { statePath, stateOf } from '../monitors/merges.ts'
import { sameUrl } from '../monitors/rows.ts'
import type { Links } from './board.ts'
import { type TrailWorld, goneMarks, markLinks, settleMark } from './trail.ts'

export const ASK_AGAIN_MS = 10 * 60_000

export type FollowWorld = {
  links: () => Record<string, Links>
  setLinks: (links: Record<string, Links>) => void
  trail: () => TrailWorld
  call: (forge: ForgeId, host: string, path: string) => Promise<unknown>
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
  now: () => number
}

export type Follow = { step: () => Promise<boolean> }

export function followPrs(w: FollowWorld): Follow {
  const asked = new Map<string, number>()
  return {
    step: async () => {
      const trail = w.trail()
      const marked = markLinks(w.links(), trail)
      if (marked) {
        w.setLinks(marked)
        w.log.debug('ticket prs matched', { n: Object.keys(marked).length })
      }
      let changed = !!marked
      const now = w.now()
      for (const [url, at] of asked) if (now - at > ASK_AGAIN_MS) asked.delete(url)
      for (const m of goneMarks(w.links(), trail.hosts)) {
        const url = sameUrl(m.url)
        if (asked.has(url)) continue
        asked.set(url, now)
        const started = w.now()
        try {
          const state = stateOf(m.forge, await w.call(m.forge, m.host, statePath(m)))
          if (state === 'open') {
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
