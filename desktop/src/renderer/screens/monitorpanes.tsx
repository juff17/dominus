import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import type { Agent } from '../api.ts'
import { eventRows } from './event-history.ts'
import { Events } from './events.tsx'
import { WatcherChat } from './logs/chat.tsx'

type Rows = Parameters<typeof eventRows>

export function MonitorPanes({ id, history, event, agent, name, children }: { id: string; history?: Rows[0]; event: Rows[1]; agent?: Agent; name: string; children: ComponentChildren }) {
  const [isOpen, setOpen] = useState(true)
  return (
    <aside aria-label="Selected monitor" style={{ flex: 1, minWidth: 440, display: 'flex', flexDirection: 'column', borderRadius: 12, background: 'var(--mantle)', overflow: 'hidden' }}>
      <div class="stack" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 16, padding: 16, overflow: 'auto' }}>
        {children}
        <Events key={id} rows={eventRows(history ?? [], event)} />
      </div>
      <WatcherChat id="monitor" agent={agent} name={name} isOpen={isOpen} onToggle={() => setOpen(o => !o)} />
    </aside>
  )
}
