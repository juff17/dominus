import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import type { Agent } from '../api.ts'
import { SplitPanes, WholeRows } from '../split.tsx'
import { Fold } from '../split-model.ts'
import { checkText, eventCount, eventRows } from './event-history.ts'
import { Events } from './events.tsx'
import { watcherChat } from './logs/chat.tsx'

type Rows = Parameters<typeof eventRows>

export function MonitorPanes({ id, history, event, agent, children }: { id: string; history?: Rows[0]; event: Rows[1]; agent?: Agent; children: ComponentChildren }) {
  const [fold, setFold] = useState<Fold>(Fold.None)
  const rows = eventRows(history ?? [], event)
  const newest = rows.find(r => r.kind === 'event')
  const events = {
    name: 'Events',
    sub: eventCount(rows) || '',
    last: newest ? checkText(newest.text) : 'Nothing yet.',
    body: (
      <WholeRows key={id}>
        <Events rows={rows} />
      </WholeRows>
    ),
  }
  return (
    <aside aria-label="Selected monitor" class="run-monitor">
      <div class="stack run-about">{children}</div>
      <SplitPanes id="monitor" top={events} bottom={watcherChat(agent)} fold={fold} onFold={setFold} />
    </aside>
  )
}
