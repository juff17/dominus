import type { Agent } from '../api.ts'
import { AgentTerminal } from './session.tsx'

export function MonitorSession({ agent }: { agent?: Agent }) {
  return (
    <section aria-label="Session" class="monitor-session" style={{ flex: '1 0 320px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <h3 style={{ fontSize: 13 }}>Session</h3>
      {agent ? <AgentTerminal key={agent.id} a={agent} /> : <span class="sub">Its session has ended.</span>}
    </section>
  )
}
