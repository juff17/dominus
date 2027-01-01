import { Component, type ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { PopTab } from '../../../main/popaddress.ts'
import { mainTab, useAgentView } from '../../agentpane.ts'
import { type Agent, D, First, Screen, go, openAgent, useLive } from '../../api.ts'
import { type View, agentAt, viewOf } from '../../agentids.ts'
import { useSync } from '../../effects.ts'
import { useGotCurrent, useGotFirst } from '../../endpoints.ts'
import { CloseButton, Tabs } from '../../parts.tsx'
import { Tone } from '../../states.ts'
import { useClickAway, useEscape } from '../../ui.tsx'
import { couldntRead } from '../../read-names.ts'
import { Detail } from '../approvals.tsx'
import { NOTE_ID, NoteDetail } from '../notedetail.tsx'
import { useWatchers } from '../logs/reports.ts'
import { LogsTab } from '../logs/tabs.tsx'
import { One, watcherAgent } from '../logs/watchers.tsx'
import { MonitorPane } from '../running.tsx'
import { AgentPane, useChangesPane } from '../session.tsx'
import { epicColors } from '../epic-colors.ts'
import { TicketSheet } from '../ticket-sheet.tsx'
import { columnName } from '../tickets.tsx'
import { NewMonitor, NewTicket, NewWatcher } from './add.tsx'
import { type Peek, PeekKind } from './peek.ts'
import { Button } from '../../button.tsx'

export function PeekPanel({ peek, set }: { peek: Peek; set: (p: Peek | null) => void }) {
  const close = () => set(null)
  const me = useRef<HTMLDivElement>(null)
  useClickAway(me, true, close)
  useEscape(() => peek.kind !== PeekKind.Ticket && close())
  const a = agentAt(useLive().snapshot?.agents ?? [], peek.kind === PeekKind.Agent ? peek.id : undefined)
  const view = useRef<View | null>(null)
  if (a) view.current = viewOf(view.current, a)
  return (
    <div ref={me} class="over hub-peek" data-peek={peek.kind}>
      <PanelGuard key={`${peek.kind}:${a ? view.current?.key : peek.id}`} peek={peek} close={close}>
        <PeekBody peek={peek} set={set} close={close} />
      </PanelGuard>
    </div>
  )
}

class PanelGuard extends Component<{ peek: Peek; close: () => void; children: ComponentChildren }, { why: string }> {
  override state = { why: '' }
  override componentDidCatch(err: unknown): void {
    const e = err instanceof Error ? err : new Error(String(err))
    this.setState({ why: e.message || 'unknown error' })
    D().hub.widgetFailed(`peek-${this.props.peek.kind}`, this.props.peek.id, e.message, e.stack ?? '')
  }
  override render() {
    return this.state.why ? <Gone close={this.props.close} isBad text={`This panel stopped: ${this.state.why}`} /> : this.props.children
  }
}

function PeekHead({ close, act, children }: { close: () => void; act?: { name: string; run: () => void }; children: ComponentChildren }) {
  return (
    <header class="over-head">
      {children}
      {act && (
        <Button onClick={act.run}>
          {act.name}
        </Button>
      )}
      <CloseButton onClick={close} />
    </header>
  )
}

function Shell({ title, close, open, openName, children }: { title: string; close: () => void; open: () => void; openName: string; children: ComponentChildren }) {
  return (
    <section aria-label={title} class="hub-peek-box">
      <PeekHead close={close} act={{ name: openName, run: open }}>
        <h2 class="ellipsis grow">{title}</h2>
      </PeekHead>
      <div class="hub-peek-body">{children}</div>
    </section>
  )
}

function Gone({ close, text, isBad, retry }: { close: () => void; text: string; isBad?: boolean; retry?: () => void }) {
  useEscape(close)
  return (
    <section class="hub-peek-box">
      <PeekHead close={close} act={retry && { name: 'Try again', run: retry }}>
        <span class="grow in-tone" data-tone={isBad ? Tone.Danger : Tone.Quiet}>
          {text}
        </span>
      </PeekHead>
    </section>
  )
}

function Settled({ close }: { close: () => void }) {
  useLayoutEffect(close, [])
  return null
}

function AgentPeek({ a, id, follow, close }: { a: Agent; id: string; follow: (id: string) => void; close: () => void }) {
  useSync(() => {
    if (a.id !== id) follow(a.id)
    return null
  }, [a.id, id])
  const main = mainTab(useAgentView())
  const [isChanges, setChanges] = useState(false)
  const tab = isChanges ? PopTab.Changes : main
  const { changes, pane, onTyper } = useChangesPane(a, isChanges)
  return (
    <Shell title={a.title} close={close} open={() => void openAgent(a, tab)} openName="Go to session">
      <div class="hub-peek-term">
        <Tabs
          label="Session views"
          at={tab}
          tabs={[
            { id: main, name: 'Chat' },
            { id: PopTab.Changes, name: 'Changes', count: changes.data?.files.length, isExact: true },
          ]}
          onPick={t => setChanges(t === PopTab.Changes)}
        />
        <AgentPane a={a} isShown={!isChanges} onTyper={onTyper} />
        {pane}
      </div>
    </Shell>
  )
}

function MonitorPeek({ id, close }: { id: string; close: () => void }) {
  const { data, error, reload } = useGotCurrent('GET /v1/monitors')
  const m = data?.monitors.find(x => x.key === id)
  if (!m) {
    if (data) return <Gone close={close} text="This monitor is gone." />
    return error ? <Gone close={close} text={couldntRead('the monitors', error)} isBad retry={reload} /> : <Gone close={close} text="Reading the monitor…" />
  }
  return (
    <Shell title="Monitor" close={close} open={() => void go({ screen: Screen.Monitors, tab: 'running', id })} openName="Open in Monitors">
      <div class="hub-peek-monitor">
        <MonitorPane m={m} />
      </div>
    </Shell>
  )
}

function WatcherPeek({ id, agents, close }: { id: string; agents: readonly Agent[]; close: () => void }) {
  const { data, error, reload } = useWatchers()
  const w = data?.watchers.find(x => x.id === id)
  if (!data || !w) {
    if (data) return <Gone close={close} text="This watcher is gone." />
    return error ? <Gone close={close} text={couldntRead('the watchers', error)} isBad retry={reload} /> : <Gone close={close} text="Reading the watcher…" />
  }
  return (
    <Shell title="Log watcher" close={close} open={() => void go({ screen: Screen.Logs, tab: LogsTab.Watchers, id })} openName="Open in Logs">
      <div class="hub-peek-watcher">
        <One w={w} agent={watcherAgent(agents, w)} reports={data.reports.filter(r => r.watcherId === id)} />
      </div>
    </Shell>
  )
}

function PeekBody({ peek, set, close }: { peek: Peek; set: (p: Peek | null) => void; close: () => void }) {
  const { snapshot } = useLive()
  const tickets = useGotFirst(First.Current, peek.kind === PeekKind.Ticket, 'GET /v1/tickets')
  if (!snapshot) return <Gone close={close} text="Connecting to dominusd…" />
  if (peek.kind === PeekKind.Approval) {
    const list = snapshot.proposals.filter(p => p.isOnApprovals)
    if (!list.some(p => p.id === peek.id)) return <Settled close={close} />
    return (
      <Shell title="Approval" close={close} open={() => void go({ screen: Screen.Approvals, id: peek.id })} openName="Open in Approvals">
        <Detail key={peek.id} id={peek.id} list={list} step={id => set(id ? { kind: PeekKind.Approval, id } : null)} onSent={close} />
      </Shell>
    )
  }
  if (peek.kind === PeekKind.Note) {
    const notes = snapshot.notes
    const note = notes.find(n => n.file === peek.id)
    if (!note) return <Settled close={close} />
    return (
      <Shell title="Note" close={close} open={() => void go({ screen: Screen.Approvals, id: `${NOTE_ID}${note.file}` })} openName="Open in Approvals">
        <NoteDetail note={note} notes={notes} onStep={to => set(to ? { kind: PeekKind.Note, id: to.file } : null)} />
      </Shell>
    )
  }
  if (peek.kind === PeekKind.Agent) {
    const a = agentAt(snapshot.agents, peek.id)
    if (!a) return <Gone close={close} text="This agent has ended." />
    return <AgentPeek a={a} id={peek.id} follow={id => set({ kind: PeekKind.Agent, id })} close={close} />
  }
  if (peek.kind === PeekKind.Monitor) return <MonitorPeek id={peek.id} close={close} />
  if (peek.kind === PeekKind.NewMonitor)
    return (
      <Shell title="Add a monitor" close={close} open={() => void go({ screen: Screen.Monitors, tab: 'prs' })} openName="Open in Monitors">
        <NewMonitor onStarted={close} />
      </Shell>
    )
  if (peek.kind === PeekKind.NewWatcher)
    return (
      <Shell title="Add a watcher" close={close} open={() => void go({ screen: Screen.Logs, tab: LogsTab.Watchers })} openName="Open in Logs">
        <NewWatcher onStarted={id => set(id ? { kind: PeekKind.Watcher, id } : null)} />
      </Shell>
    )
  if (peek.kind === PeekKind.NewTicket)
    return (
      <Shell title="Create ticket" close={close} open={() => void go({ screen: Screen.Tickets, tab: 'drafts' })} openName="Open in Tickets">
        <NewTicket onWritten={close} close={close} />
      </Shell>
    )
  if (peek.kind === PeekKind.Watcher) return <WatcherPeek id={peek.id} agents={snapshot.agents} close={close} />
  const t = tickets.data?.tickets.find(x => x.key === peek.id)
  if (!t || !tickets.data) {
    if (tickets.data) return <Gone close={close} text="This ticket isn’t on the board any more." />
    return tickets.error ? <Gone close={close} text={couldntRead('the board', tickets.error)} isBad retry={tickets.reload} /> : <Gone close={close} text="Reading the board…" />
  }
  const agentOf = (id: string | null) => (id ? snapshot.agents.find(a => a.id === id) : undefined)
  return (
    <div class="hub-peek-box">
      <TicketSheet t={t} column={columnName(tickets.data, t)} agentOf={agentOf} colors={epicColors(tickets.data.tickets)} close={close} />
    </div>
  )
}
