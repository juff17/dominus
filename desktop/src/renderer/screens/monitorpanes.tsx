import type { Agent } from '../api.ts'
import { eventRows } from './event-history.ts'
import { Events } from './events.tsx'
import { AgentTerminal } from './session.tsx'

type Rows = Parameters<typeof eventRows>

export function MonitorPanes({ history, event, agent }: { history?: Rows[0]; event: Rows[1]; agent?: Agent }) {
  return (
    <>
      <Events rows={eventRows(history ?? [], event)} />
      <section aria-label="Session" class="monitor-session" style={{ flex: '1 0 320px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <h3 style={{ fontSize: 13 }}>Session</h3>
        {agent ? <AgentTerminal key={agent.id} a={agent} /> : <span class="sub">Its session has ended.</span>}
      </section>
    </>
  )
}
