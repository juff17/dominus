import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import type { Agent } from '../api.ts'
import { useGotOn } from '../endpoints.ts'
import { useAdjust } from '../effects.ts'
import { type Pane, SplitPanes, WholeRows } from '../split.tsx'
import { Fold } from '../split-model.ts'
import { Prose } from './draft-markdown.tsx'
import { checkText, eventCount, eventRows } from './event-history.ts'
import { Events } from './events.tsx'
import { watcherChat } from './logs/chat.tsx'
import { Transcript } from './past.tsx'

type Rows = Parameters<typeof eventRows>

function SessionPanes({ id, foldedFor, isFitted, label, top, bottom, children }: { id: string; foldedFor?: string; isFitted?: boolean; label: string; top: Pane; bottom: Pane; children: ComponentChildren }) {
  const start = foldedFor === undefined ? Fold.None : Fold.Top
  const [fold, setFold] = useState<Fold>(start)
  useAdjust(() => setFold(start), [foldedFor])
  return (
    <aside aria-label={label} class="run-monitor">
      <div class="stack run-about">{children}</div>
      <SplitPanes id={id} isFitted={isFitted} top={top} bottom={bottom} fold={fold} onFold={setFold} />
    </aside>
  )
}

export function MonitorPanes({ id, history, event, agent, children }: { id: string; history?: Rows[0]; event: Rows[1]; agent?: Agent; children: ComponentChildren }) {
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
    <SessionPanes id="monitor" foldedFor={id} label="Selected monitor" top={events} bottom={watcherChat(agent)}>
      {children}
    </SessionPanes>
  )
}

function WholeMessage({ agent, text }: { agent: Agent; text: string }) {
  const { data, error } = useGotOn([agent.last?.text, agent.stateSince], agent.last, 'GET /v1/agents/{agentId}/last-message', { agentId: agent.id })
  return (
    <div class="split-text">
      <Prose body={(!error && data?.message?.text) || text} label="Last message" />
    </div>
  )
}

export function AgentPanes({ id, agent, children }: { id: string; agent?: Agent; children: ComponentChildren }) {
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
    body: <WholeMessage key={id} agent={agent} text={text} />,
  }
  return (
    <SessionPanes id="agent" isFitted label={label} top={said} bottom={{ ...chat, sub: chat.sub === text ? undefined : chat.sub }}>
      {children}
    </SessionPanes>
  )
}
