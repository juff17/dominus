import { Component, type ComponentChildren } from 'preact'
import { useLayoutEffect, useState } from 'preact/hooks'
import { PopTab } from '../../../main/popaddress.ts'
import { type Agent, D, Screen, go, openAgent, useApi, useLive } from '../../api.ts'
import { ICON, Icon, useEscape } from '../../ui.tsx'
import { Detail } from '../approvals.tsx'
import { NOTE_ID, NoteDetail } from '../notedetail.tsx'
import { useWatchers } from '../logs/reports.ts'
import { LogsTab } from '../logs/tabs.tsx'
import { One, watcherAgent } from '../logs/watchers.tsx'
import type { PipeList } from '../monitors.tsx'
import { PipelineJobs } from '../pipeline-jobs.tsx'
import type { Running } from '../running-model.ts'
import { MonitorPane } from '../running.tsx'
import { AgentTerminal, useChangesPane } from '../session.tsx'
import { TicketSheet } from '../ticket-sheet.tsx'
import { type View as TicketView, columnName } from '../tickets.tsx'
import { NewMonitor, NewTicket, NewWatcher } from './add.tsx'
import { type Peek, PeekKind } from './peek.ts'

export function PeekPanel({ peek, set }: { peek: Peek; set: (p: Peek | null) => void }) {
  const close = () => set(null)
  useEscape(() => peek.kind !== PeekKind.Ticket && close())
  return (
    <div class="hub-peek" data-peek={peek.kind}>
      <PanelGuard key={`${peek.kind}:${peek.id}`} peek={peek} close={close}>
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
    return this.state.why ? <Gone close={this.props.close} text={`This panel stopped: ${this.state.why}`} /> : this.props.children
  }
}

function Shell({ title, close, open, openName, children }: { title: string; close: () => void; open: () => void; openName: string; children: ComponentChildren }) {
  return (
    <section aria-label={title} class="hub-peek-box">
      <header class="hub-peek-head">
        <h2 class="ellipsis">{title}</h2>
        <span style={{ flex: 1 }} />
        <button type="button" class="b b-line" onClick={open}>
          {openName}
        </button>
        <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
          <Icon d={ICON.close} size={13} width={2} />
        </button>
      </header>
      <div class="hub-peek-body">{children}</div>
    </section>
  )
}

function Gone({ close, text, retry }: { close: () => void; text: string; retry?: () => void }) {
  useEscape(close)
  return (
    <section class="hub-peek-box">
      <header class="hub-peek-head">
        <span class="sub">{text}</span>
        <span style={{ flex: 1 }} />
        {retry && (
          <button type="button" class="b b-line" onClick={retry}>
            Try now
          </button>
        )}
        <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
          <Icon d={ICON.close} size={13} width={2} />
        </button>
      </header>
    </section>
  )
}

function Settled({ close }: { close: () => void }) {
  useLayoutEffect(close, [])
  return null
}

function AgentPeek({ a, close }: { a: Agent; close: () => void }) {
  const [tab, setTab] = useState<PopTab>(PopTab.Terminal)
  const isChanges = tab === PopTab.Changes
  const { changes, pane, onTyper } = useChangesPane(a, isChanges)
  return (
    <Shell title={a.title} close={close} open={() => void openAgent(a, tab)} openName="Open session">
      <div class="hub-peek-term">
        <div role="tablist" aria-label="Session views" class="tabs">
          <button type="button" role="tab" class="tab" aria-selected={!isChanges} onClick={() => setTab(PopTab.Terminal)}>
            Session
          </button>
          <button type="button" role="tab" class="tab" aria-selected={isChanges} onClick={() => setTab(PopTab.Changes)}>
            Changes {changes.data && <span class="pill">{changes.data.files.length}</span>}
          </button>
        </div>
        <AgentTerminal a={a} isShown={!isChanges} onTyper={onTyper} />
        {pane}
      </div>
    </Shell>
  )
}

function MonitorPeek({ id, close }: { id: string; close: () => void }) {
  const { data, error, reload } = useApi<{ monitors: Running[] }>('/v1/monitors')
  const m = data?.monitors.find(x => x.key === id)
  if (!m) {
    if (data) return <Gone close={close} text="This monitor is gone." />
    return error ? <Gone close={close} text={`Couldn’t read the monitors: ${error}`} retry={reload} /> : <Gone close={close} text="Reading the monitor…" />
  }
  return (
    <Shell title="Monitor" close={close} open={() => void go({ screen: Screen.Monitors, tab: 'running', id })} openName="Open in Monitors">
      <div class="hub-peek-monitor">
        <MonitorPane m={m} />
      </div>
    </Shell>
  )
}

function PipelinePeek({ id, ask, close }: { id: string; ask?: { gate: string }; close: () => void }) {
  const { data, error, reload } = useApi<PipeList>('/v1/pipelines')
  const p = data?.pipelines.find(x => x.key === id)
  if (!p) {
    if (data) return <Gone close={close} text="This pipeline isn’t listed any more." />
    return error ? <Gone close={close} text={`Couldn’t read the pipelines: ${error}`} retry={reload} /> : <Gone close={close} text="Reading the pipeline…" />
  }
  return (
    <div class="hub-peek-box">
      <PipelineJobs
        p={p}
        ask={ask}
        end={
          <>
            <button type="button" class="b b-line" onClick={() => void go({ screen: Screen.Monitors, tab: 'pipelines', id })}>
              Open in Monitors
            </button>
            <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
              <Icon d={ICON.close} size={13} width={2} />
            </button>
          </>
        }
      />
    </div>
  )
}

function WatcherPeek({ id, agents, close }: { id: string; agents: readonly Agent[]; close: () => void }) {
  const { data, error, reload } = useWatchers()
  const w = data?.watchers.find(x => x.id === id)
  if (!data || !w) {
    if (data) return <Gone close={close} text="This watcher is gone." />
    return error ? <Gone close={close} text={`Couldn’t read the watchers: ${error}`} retry={reload} /> : <Gone close={close} text="Reading the watcher…" />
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
  const tickets = useApi<TicketView>(peek.kind === PeekKind.Ticket ? '/v1/tickets' : null)
  if (!snapshot) return <Gone close={close} text="Connecting to dominusd…" />
  if (peek.kind === PeekKind.Approval) {
    const list = snapshot.proposals.filter(p => p.isOnApprovals)
    if (!list.some(p => p.id === peek.id)) return <Settled close={close} />
    return (
      <Shell title="Approval" close={close} open={() => void go({ screen: Screen.Approvals, id: peek.id })} openName="Open in Approvals">
        <Detail key={peek.id} id={peek.id} list={list} step={id => set(id ? { kind: PeekKind.Approval, id } : null)} />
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
    const a = snapshot.agents.find(x => x.id === peek.id)
    if (!a) return <Gone close={close} text="This session has closed." />
    return <AgentPeek a={a} close={close} />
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
      <Shell title="Create a ticket" close={close} open={() => void go({ screen: Screen.Tickets, tab: 'drafts' })} openName="Open in Tickets">
        <NewTicket onWritten={close} close={close} />
      </Shell>
    )
  if (peek.kind === PeekKind.Pipeline) return <PipelinePeek id={peek.id} ask={peek.ask} close={close} />
  if (peek.kind === PeekKind.Watcher) return <WatcherPeek id={peek.id} agents={snapshot.agents} close={close} />
  const t = tickets.data?.tickets.find(x => x.key === peek.id)
  if (!t || !tickets.data) {
    if (tickets.data) return <Gone close={close} text="This ticket isn’t on the board any more." />
    return tickets.error ? <Gone close={close} text={`Couldn’t read the board: ${tickets.error}`} retry={tickets.reload} /> : <Gone close={close} text="Reading the board…" />
  }
  const agentOf = (id: string | null) => (id ? snapshot.agents.find(a => a.id === id) : undefined)
  return (
    <div class="hub-peek-box hub-peek-drawer">
      <TicketSheet t={t} column={columnName(tickets.data, t)} agentOf={agentOf} close={close} />
    </div>
  )
}
