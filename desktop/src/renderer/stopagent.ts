import { type Agent, MonitorState, State, ask } from './api.ts'
import { actOn } from './endpoints.ts'
import { ICON } from './icons.tsx'
import { nameOf } from './screens/board.tsx'

export const stopWord = (a: Pick<Agent, 'jobId' | 'failed' | 'pane'>): string => (!a.jobId ? 'Close tab' : a.failed && !a.pane ? 'Remove agent' : 'Stop agent')
export const stopIcon = (a: Pick<Agent, 'jobId' | 'failed' | 'pane'>): string => (stopWord(a) === 'Stop agent' ? ICON.stop : ICON.close)

export const canStop = (a: Agent) => Boolean(a.pane || a.jobId)

const stopping = new Set<string>()
export async function stopAgent(a: Agent, askFirst: boolean): Promise<boolean> {
  if (stopping.has(a.id)) return false
  stopping.add(a.id)
  try {
    const how = a.pane && a.jobId ? 'tab+job' : a.pane ? 'tab' : 'job'
    const live = a.monitors.filter(m => m.state !== MonitorState.Ended).length
    const also = live === 0 ? '' : live === 1 ? ' and its monitor' : ` and its ${live} monitors`
    const working = a.state === State.Working
    const mid = working ? ' mid-task' : ''
    if (how !== 'job' || askFirst || working) {
      const text = a.jobId ? `${stopWord(a).replace(' agent', ' background agent')} ${nameOf(a)}${also}${mid}? Its conversation is kept.` : `Close the tab of ${nameOf(a)}${also}${mid}?`
      if (!(await ask(text, stopWord(a), true, how === 'job' && !working ? 'hub.askStopAgent' : undefined))) return false
    }
    return (await actOn('POST /v1/agents/{agentId}/close', { agentId: a.id }, { how })).isOk
  } finally {
    stopping.delete(a.id)
  }
}
