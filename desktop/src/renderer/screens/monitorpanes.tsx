import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import type { Agent } from '../api.ts'
import { useAdjust } from '../effects.ts'
import { type Pane, SplitPanes, WholeRows } from '../split.tsx'
import { Fold } from '../split-model.ts'
import { checkText, eventCount, eventRows } from './event-history.ts'
import { Events } from './events.tsx'
import { watcherChat } from './logs/chat.tsx'
import { Transcript } from './past.tsx'

type Rows = Parameters<typeof eventRows>

function SessionPanes({ id, isFitted, label, top, bottom, fold, onFold, children }: { id: string; isFitted?: boolean; label: string; top: Pane; bottom: Pane; fold: Fold; onFold: (f: Fold) => void; children: ComponentChildren }) {
  return (
    <aside aria-label={label} class="run-monitor">
      <div class="stack run-about">{children}</div>
      <SplitPanes id={id} isFitted={isFitted} top={top} bottom={bottom} fold={fold} onFold={onFold} />
    </aside>
  )
}

export function MonitorPanes({ id, history, event, agent, children }: { id: string; history?: Rows[0]; event: Rows[1]; agent?: Agent; children: ComponentChildren }) {
  const [fold, setFold] = useState<Fold>(Fold.Top)
  useAdjust(() => setFold(Fold.Top), [id])
  const rows = eventRows(history ?? [], event)
  const newest = rows.find(r => r.kind === 'event')
  const events = {
    name: 'Events',
    count: eventCount(rows),
    last: newest ? checkText(newest.text) : 'Nothing yet.',
    body: (
      <WholeRows key={id}>
        <Events rows={rows} />
      </WholeRows>
    ),
  }
  return (
    <SessionPanes id="monitor" label="Selected monitor" top={events} bottom={watcherChat(agent)} fold={fold} onFold={setFold}>
      {children}
    </SessionPanes>
  )
}

export function AgentPanes({ id, agent, children }: { id: string; agent?: Agent; children: ComponentChildren }) {
  const [fold, setFold] = useState<Fold>(Fold.None)
  const label = 'Selected agent'
  if (!agent)
    return (
      <aside aria-label={label} class="run-monitor">
        <div class="stack run-about">{children}</div>
        <Transcript key={id} id={id} />
      </aside>
    )
  const chat = watcherChat(agent)
  const text = agent.last?.text ?? 'Nothing yet.'
  const said = {
    name: 'Last message',
    sub: agent.last && (agent.last.who === 'you' ? 'from you' : 'from the agent'),
    last: text,
    body: (
      <p key={id} class="split-text">
        {text}
      </p>
    ),
  }
  return (
    <SessionPanes id="agent" isFitted label={label} top={said} bottom={{ ...chat, sub: chat.sub === text ? undefined : chat.sub }} fold={fold} onFold={setFold}>
      {children}
    </SessionPanes>
  )
}
