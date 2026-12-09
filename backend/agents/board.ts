import { skillAt } from '../core/hub-skills.ts'
import { t } from '../core/text.ts'
import type { Agent, AgentState, Monitor, MonitorState } from './classify.ts'

export type Lane = AgentState
export type Lanes<A> = Record<Lane, A[]>
export type StripMonitor<A> = Monitor & { agent: A }
export type Counts = Record<Lane, number> & { watching: number; monitors: number }

type Placed = Pick<Agent, 'state' | 'since' | 'monitors' | 'watcher' | 'prompt'>

const WATCHER = new RegExp(skillAt('pr-babysit|pipeline-watch|log-watcher'))
export const startedToWatch = (prompt: string | undefined): boolean => WATCHER.test((prompt ?? '').trim())
const WATCH_KINDS = new Set(['pr-babysit', 'pipeline-watch', 'log-watcher'])
export const watches = (a: Placed): boolean => Boolean(a.watcher) || startedToWatch(a.prompt) || a.monitors.some(m => m.state !== 'ended' && WATCH_KINDS.has(m.kind))

export const laneOf = (a: Placed): Lane | null => (!watches(a) || a.state === 'needs' ? a.state : null)

export function lanes<A extends Placed>(agents: readonly A[]): Lanes<A> {
  const by = (state: Lane) => agents.filter(a => laneOf(a) === state)
  const old = (a: A, b: A) => a.since - b.since
  const recent = (a: A, b: A) => b.since - a.since
  return {
    needs: by('needs').sort(old),
    working: by('working').sort(recent),
    done: by('done').sort(recent),
    idle: by('idle').sort(old),
  }
}

const STRIP_RANK: Record<MonitorState, number> = { action: 0, stale: 1, watching: 2, ended: 3 }

export function monitorsOf<A extends Pick<Agent, 'monitors'>>(agents: readonly A[]): StripMonitor<A>[] {
  return agents
    .flatMap(a => a.monitors.map(m => ({ ...m, agent: a })))
    .sort((a, b) => STRIP_RANK[a.state] - STRIP_RANK[b.state] || (b.event?.at ?? b.startedAt) - (a.event?.at ?? a.startedAt))
}

export function counts(agents: readonly (Placed & Pick<Agent, 'monitors'>)[]): Counts {
  const l = lanes(agents)
  return {
    needs: l.needs.length,
    working: l.working.length,
    done: l.done.length,
    idle: l.idle.length,
    watching: agents.reduce((n, a) => n + a.monitors.filter(m => m.state === 'watching').length, 0),
    monitors: agents.reduce((n, a) => n + a.monitors.length, 0),
  }
}

export function where(a: Pick<Agent, 'pane' | 'kind' | 'stopped'>, win: number): string {
  if (a.stopped) return t('hub.where.stopped')
  if (a.pane) {
    const tab = t('hub.where.tab', { n: a.pane.tab })
    return a.pane.win === win || !a.pane.win ? tab : t('hub.where.otherWindow', { win: a.pane.win, tab })
  }
  return t(a.kind === 'bg' ? 'hub.where.bg' : 'hub.where.terminal')
}
