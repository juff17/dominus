import { laneOf } from './board.ts'
import type { AgentState } from './classify.ts'
import { laneOrder } from './order.ts'

type Carded = Parameters<typeof laneOf>[0] & { id: string; title: string }

export function lanes<A extends Carded>(agents: readonly A[]): Record<AgentState, A[]> {
  const by = (state: AgentState) => agents.filter(a => laneOf(a) === state).sort(laneOrder(state))
  return { needs: by('needs'), working: by('working'), done: by('done'), idle: by('idle') }
}
