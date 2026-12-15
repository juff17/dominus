import type { Agent, AgentState } from './classify.ts'

type Ordered = Pick<Agent, 'id' | 'title' | 'since'>
type Order = (a: Ordered, b: Ordered) => number

const byTitle: Order = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }) || a.id.localeCompare(b.id)
const old: Order = (a, b) => a.since - b.since || byTitle(a, b)
const recent: Order = (a, b) => b.since - a.since || byTitle(a, b)
const ORDER: Record<AgentState, Order> = { needs: old, working: byTitle, done: recent, idle: old }

export const laneOrder = (lane: AgentState): Order => ORDER[lane]
