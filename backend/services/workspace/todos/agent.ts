import { type Agent, AgentKind } from '../../../agents/classify.ts'
import type { Item } from './store.ts'

export type Handed = Pick<Agent, 'kind' | 'title' | 'pane' | 'jobId'>

export function handedAgent<A extends Handed>(item: Pick<Item, 'handoff'>, agents: readonly A[], server = ''): A | null {
  const { pane, name, jobId, server: was } = item.handoff ?? {}
  if (!pane && !name && !jobId) return null
  if (pane && was && server && was !== server) return null
  const isIt = (a: A): boolean => (pane ? a.pane?.pane === pane : jobId ? a.jobId === jobId : a.kind === AgentKind.Bg && a.title === name)
  return agents.find(isIt) ?? null
}
