import { AgentView } from '../../../backend/settings/agent-view.ts'
import { PopTab } from '../main/popaddress.ts'
import { useGot } from './endpoints.ts'

const KEY = 'general.agentView'
const isView = (v: unknown): v is AgentView => v === AgentView.Chat || v === AgentView.Terminal

let last: AgentView | null = null

export function useAgentView(): AgentView | null {
  const { data, error } = useGot('GET /v1/settings')
  const saved = data?.sections.flatMap(s => s.rows).find(r => r.key === KEY)?.value
  if (isView(saved)) last = saved
  return last ?? (error || data ? AgentView.Terminal : null)
}

export const mainTab = (view: AgentView | null): PopTab => (view === AgentView.Chat ? PopTab.Chat : PopTab.Terminal)

export function tabAt(tab: string | undefined, view: AgentView | null): PopTab {
  const known = Object.values(PopTab).find(t => t === tab)
  return !known || (known === PopTab.Chat && view === AgentView.Terminal) ? mainTab(view) : known
}
