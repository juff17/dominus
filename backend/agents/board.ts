import { skillAt } from '../core/hub-skills.ts'
import { WATCHER_HEAD } from '../core/prompts/logs.ts'
import { t } from '../core/text.ts'
import { type Agent, AgentKind, AgentState, type Monitor, MonitorState } from './classify.ts'
import { laneOrder } from './order.ts'
import { isHiddenRole } from './roles.ts'

export type Lane = AgentState
export type Lanes<A> = Record<Lane, A[]>
export type StripMonitor<A> = Monitor & { agent: A }
export type Counts = Record<Lane, number> & { watching: number; monitors: number }

type Placed = Pick<Agent, 'state' | 'since' | 'monitors' | 'watcher' | 'draftWriter' | 'prompt' | 'role'>

const WATCHER = new RegExp(skillAt('pr-babysit|log-watcher'))
export const startedToWatch = (prompt: string | undefined): boolean => WATCHER.test((prompt ?? '').trim()) || (prompt ?? '').startsWith(`${WATCHER_HEAD} w`)
const WATCH_KINDS = new Set(['pr-babysit', 'log-watcher'])
export const watches = (a: Placed): boolean => Boolean(a.watcher) || startedToWatch(a.prompt) || a.monitors.some(m => m.state !== MonitorState.Ended && WATCH_KINDS.has(m.kind))

const DRAFT_WRITER = /^\/\S+ (?:write|revise) draft d[a-z0-9]{6,24}(?!\S)/
export const startedToDraft = (prompt: string | undefined): boolean => DRAFT_WRITER.test((prompt ?? '').trim())
const writesDraft = (a: Placed): boolean => Boolean(a.draftWriter) || startedToDraft(a.prompt)

export const laneOf = (a: Placed): Lane | null => (isHiddenRole(a.role) ? null : a.state === AgentState.Needs || !(watches(a) || writesDraft(a)) ? a.state : null)

export function lanes<A extends Placed & Pick<Agent, 'id' | 'title'>>(agents: readonly A[]): Lanes<A> {
  const by = (state: Lane) => agents.filter(a => laneOf(a) === state).sort(laneOrder(state))
  return { needs: by(AgentState.Needs), working: by(AgentState.Working), done: by(AgentState.Done), idle: by(AgentState.Idle) }
}

const STRIP_RANK: Record<MonitorState, number> = { action: 0, stale: 1, watching: 2, ended: 3 }

export function monitorsOf<A extends Pick<Agent, 'monitors'>>(agents: readonly A[]): StripMonitor<A>[] {
  return agents
    .flatMap(a => a.monitors.map(m => ({ ...m, agent: a })))
    .sort((a, b) => STRIP_RANK[a.state] - STRIP_RANK[b.state] || (b.event?.at ?? b.startedAt) - (a.event?.at ?? a.startedAt))
}

export function counts(agents: readonly (Placed & Pick<Agent, 'monitors'>)[]): Counts {
  const n = (lane: Lane) => agents.filter(a => laneOf(a) === lane).length
  return {
    needs: n(AgentState.Needs),
    working: n(AgentState.Working),
    done: n(AgentState.Done),
    idle: n(AgentState.Idle),
    watching: agents.reduce((n, a) => n + a.monitors.filter(m => m.state === MonitorState.Watching).length, 0),
    monitors: agents.reduce((n, a) => n + a.monitors.length, 0),
  }
}

export function where(a: Pick<Agent, 'pane' | 'kind' | 'stopped'>, win: number): string {
  if (a.stopped) return t('hub.where.stopped')
  if (a.pane) {
    const tab = t('hub.where.tab', { n: a.pane.tab })
    return a.pane.win === win || !a.pane.win ? tab : t('hub.where.otherWindow', { win: a.pane.win, tab })
  }
  return t(a.kind === AgentKind.Bg ? 'hub.where.bg' : 'hub.where.terminal')
}
