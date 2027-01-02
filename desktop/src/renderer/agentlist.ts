import { useRef } from 'preact/hooks'
import { holds } from '../../../backend/core/find.ts'
import { type Agent, Screen, type State, asking, currentNav, openAgent, useLive, useNav, useSetting } from './api.ts'
import { changes, useSteady } from './effects.ts'
import { inListOrder, nextAfter } from './lastsession.ts'
import { stopAgent } from './stopagent.ts'

export const LANES: readonly State[] = ['needs', 'working', 'done', 'idle']

let q = ''
const told = changes()
const setQ = (next: string): void => {
  q = next
  told.tell()
}

export function useAgentList() {
  told.useChanges()
  const { snapshot } = useLive()
  const { route } = useNav()
  const here = route.screen === Screen.Session ? route.agentId : undefined
  const agents = inListOrder(
    (snapshot?.agents ?? []).filter(a => a.lane !== null || a.id === here),
    LANES,
  )
  const ql = q.toLowerCase()
  const matching = agents.filter(x => holds(q, [x.title, x.repo, x.branch ?? '', x.prompt]))
  return { agents, matching, here, q, ql, setQ }
}

export function useStop(): (a: Agent) => Promise<void> {
  const list = useAgentList()
  const askFirst = useSetting('hub.askStopAgent') !== false
  const listed = useRef(list)
  listed.current = list
  return useSteady(async x => {
    const before = listed.current
    if (!(await stopAgent(x, askFirst))) return
    const { route: at } = currentNav()
    if (at.screen !== Screen.Session || at.agentId !== x.id) return
    const now = listed.current.agents
    const next = nextAfter(before.matching, x.id, now) ?? nextAfter(before.agents, x.id, now)
    if (next && !asking()) void openAgent(next)
  })
}
