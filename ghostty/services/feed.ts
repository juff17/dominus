// Following dominusd's snapshot (snapshot.ts) from the hub, the rail and the
// popups: each one on /v1/events (core/api.ts), which starts dominusd when
// nothing answers and connects again, backing off, when it drops. While
// dominusd is down a client keeps the last snapshot it had and says so.

import type { Agent } from '../agents/classify.ts'
import { type ApiEvent, events } from '../core/api.ts'
import { logger } from '../core/log.ts'
import type { Snapshot } from './snapshot.ts'

const log = logger('client')

export type Feed = {
  // Each snapshot dominusd sends.
  snapshot?: (s: Snapshot) => void
  // dominusd stopped answering (`err` says how), and answers again.
  down?: (err: string) => void
  up?: () => void
}

// Follows until the returned function is called. `down` is said once per
// outage, not on every try to connect again.
export function follow(feed: Feed, follow: (on: (e: ApiEvent) => void) => () => void = events): () => void {
  let isDown = false
  return follow(e => {
    // One sent before the watch's first look (at 0, as a dominusd just
    // started sends) has no agents yet, not none: taken, it would empty the
    // board and spend an open the tray asked for.
    if (e.type === 'snapshot') {
      const s = e.data as Snapshot
      if (s.at > 0) feed.snapshot?.(s)
    } else if (e.type === 'connection') {
      const c = e.data as { isUp: boolean; err?: string }
      if (c.isUp && isDown) {
        isDown = false
        log.info('dominusd answering again', {})
        feed.up?.()
      } else if (!c.isUp && !isDown) {
        isDown = true
        feed.down?.(c.err ?? '')
      }
    }
  })
}

// The agents as dominusd last listed them, for a popup's world: it starts
// following on the first ask, so a world that never asks (dominusd's own,
// which has the agents in hand) never connects to itself. null until the
// first snapshot comes. `first` waits for that snapshot, so a popup that
// opens on an agent's row doesn't pick it from an empty list; `isDown` says
// dominusd stopped answering and the list is the last one it sent.
export type AgentsFeed = (() => Agent[] | null) & {
  first: (ms?: number) => Promise<Agent[] | null>
  isDown: () => boolean
  // The last snapshot's version of the resource at `path` (Snapshot.revs).
  rev: (path: string) => string | undefined
}

// How long `first` waits for dominusd before the popup goes on without it.
export const FIRST_MS = 3000

export function agentsFeed(start: typeof follow = follow): AgentsFeed {
  let agents: Agent[] | null = null
  let revs: Record<string, string> = {}
  let started = false
  let isDown = false
  let seenAt = 0
  const waiting = new Set<() => void>()
  const begin = () => {
    if (started) return
    started = true
    start({
      snapshot: s => {
        agents = s.agents
        revs = s.revs ?? {}
        seenAt = s.at
        isDown = false
        // One from before the watch's first look (at 0) has no agents to go
        // by yet: `first` waits on for the next.
        if (s.at > 0) for (const w of [...waiting]) w()
      },
      down: () => void (isDown = true),
      up: () => void (isDown = false),
    })
  }
  const feed = (() => {
    begin()
    return agents
  }) as AgentsFeed
  feed.first = (ms = FIRST_MS) => {
    begin()
    if (agents && seenAt > 0) return Promise.resolve(agents)
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer)
        waiting.delete(done)
        resolve(agents)
      }
      const timer = setTimeout(done, ms)
      waiting.add(done)
    })
  }
  feed.isDown = () => isDown
  feed.rev = path => {
    begin()
    return revs[path]
  }
  return feed
}
