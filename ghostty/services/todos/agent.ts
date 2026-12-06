// The agent a todo was handed to, the same for every client (dominusd sends
// its id with the todo; the Todo pane's g uses it too): a tab agent by its
// pane, a background one by its job, or by the exact name it was started
// under for a hand-off recorded before jobs were (launch in
// agents/launch.ts). Never a guess from the prompt, which a short title would
// find in some other agent's.

import type { Agent } from '../../agents/classify.ts'
import type { Item } from './store.ts'

export type Handed = Pick<Agent, 'kind' | 'title' | 'pane' | 'jobId'>

// tmux numbers panes from %0 again on a new server, so a pane recorded under
// another tab server than `server` (its start time) is some other tab's. A
// server that wasn't recorded, or that tmux didn't say, is taken to be the
// same.
export function handedAgent<A extends Handed>(item: Pick<Item, 'handoff'>, agents: readonly A[], server = ''): A | null {
  const { pane, name, jobId, server: was } = item.handoff ?? {}
  if (!pane && !name && !jobId) return null
  if (pane && was && server && was !== server) return null
  const isIt = (a: A): boolean => (pane ? a.pane?.pane === pane : jobId ? a.jobId === jobId : a.kind === 'bg' && a.title === name)
  return agents.find(isIt) ?? null
}
