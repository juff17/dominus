import { useEffect, useRef, useState } from 'preact/hooks'
import { modelName } from '../../../../backend/settings/models.ts'
import { type Agent, First, home, messageOf, Need, pin, popped, useLive, useNav, useOnce, usePinned } from '../api.ts'
import { useAdjust, useRetry, useSync } from '../effects.ts'
import { Ages, Check, Tabs } from '../parts.tsx'
import { STATE, stateLook } from '../states.ts'
import { Empty, HIGH_CONTEXT, useEscape } from '../ui.tsx'
import { ageOf, ctxPct, nameOf, whereOf } from './board.tsx'
import { type ChangeView, ChangesTab, seenAs } from './changes.tsx'
import { type Got, actOn, send, useGotCurrent, useGotFirst, useGotOn } from '../endpoints.ts'
import { isAgentView } from '../agentview.ts'
import { mainTab, tabAt, useAgentView } from '../agentpane.ts'
import { useChangesBeat } from '../changesbeat.ts'
import { everySeen } from '../sight.ts'
import { AgentView } from '../../../../backend/settings/agent-view.ts'
import { Chat } from './chat/chat.tsx'
import { chatTyper } from './chat/talk.ts'
import { PopTab } from '../../main/popaddress.ts'
import { towardDiagrams } from '../ahead.ts'
import { claimTab, popAgent, setTyper, shellOf, typerElsewhere, useHold } from '../windows.ts'
import { Elsewhere, PopButton } from './popout.tsx'
import { Term, type Typer } from './terminal.tsx'
import type { Diagram } from '../../../../backend/services/workspace/diagrams/api.ts'
import { SessionDiagrams } from './diagrams.tsx'
import { PastView, usePast, usePastAgent } from './past.tsx'
import { settled } from '../lastsession.ts'
import { type View, agentAt, viewOf } from '../agentids.ts'
import { offerTyper } from './offertyper.ts'
import { OpenIn, WorkTree } from './family.tsx'
import { Inspector, SessionFacts, SessionHead } from './sessionhead.tsx'
import { Button } from '../button.tsx'
import { ICON } from '../icons.tsx'
import { useAgentList, useStop } from '../agentlist.ts'
import { canStop, stopIcon, stopWord } from '../stopagent.ts'
import { Queue } from './queue.tsx'

export function Session() {
  const { snapshot } = useLive()
  const { route } = useNav()
  const { agents, q } = useAgentList()
  const past = usePast(q)
  const stop = useStop()
  const pinned = usePinned(agents, 'agentId')
  const a = pinned ?? (route.isPast ? undefined : agentAt(snapshot?.agents ?? [], route.agentId))
  const last = useRef<Agent | null>(null)
  if (a) last.current = a
  useSync(() => {
    if (a && route.agentId && (a.id !== route.agentId || route.isPast)) pin({ agentId: a.id, isPast: undefined })
    return null
  }, [a?.id, route.agentId, route.isPast])
  const [shellOf, setShellOf] = useState<string | null>(null)
  const held = !a && shellOf !== null && shellOf === route.agentId && last.current?.id === shellOf ? last.current : null
  const shown = a ?? held
  const view = useRef<View | null>(null)
  if (shown) view.current = viewOf(view.current, shown)
  const ended = usePastAgent(snapshot && !shown ? route.agentId : undefined, past.page?.agents ?? [])
  const found = shown || ended.past ? 'yes' : !snapshot || ended.isLoading ? 'loading' : 'no'
  useEffect(() => {
    const next = settled(route, found)
    if (next) pin(next)
  }, [route, found])
  const lastPast = useRef<string | null>(null)
  if (!snapshot) return <Empty>Connecting to dominusd…</Empty>
  const pastShown = ended.past
  if (pastShown) lastPast.current = pastShown.id
  return (
    <div class="page">
      {popped && <Queue />}
      {shown ? (
        <Agentview key={view.current?.key} a={shown} tab={route.tab} visit={route.visit} stop={stop} ended={!a} onShell={open => setShellOf(open ? shown.id : null)} />
      ) : pastShown ? (
        <PastView key={pastShown.id} p={pastShown} confirmed={ended.confirmed} />
      ) : (
        <Empty>{!route.agentId ? 'No agents yet. Start one with New agent.' : route.agentId === lastPast.current ? 'Reopening it: it shows here once it starts.' : ended.isLoading ? 'Reading the agent…' : 'This agent has ended. Pick another in the sidebar.'}</Empty>
      )}
    </div>
  )
}

const CHANGES_EVERY_MS = 8000

function noteBlockOf(a: Agent): string {
  if (a.isStopped) return `${nameOf(a)} is stopped: restart it to send it a note`
  if (a.need === Need.Permission || a.need === Need.Question || a.need === Need.Input) return `${nameOf(a)} needs you: answer it in its terminal first`
  return ''
}

export function useChangesPane(a: Agent, isShown: boolean, ended = false) {
  const [view, setView] = useState<ChangeView>({ space: false })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!isShown) return
    return everySeen(() => setTick(n => n + 1), CHANGES_EVERY_MS)
  }, [isShown])
  const beat = useChangesBeat(a, isShown)
  const changes = useGotOn([beat, tick], !ended, 'GET /v1/agents/{agentId}/changes', { agentId: a.id, ...seenAs(view) })
  const [changesOpened, setChangesOpened] = useState(isShown)
  if (isShown && !changesOpened) setChangesOpened(true)
  const typer = useRef<Typer | null>(null)
  const typeNote = (text: string): Promise<void> => (typer.current ? typer.current(text) : Promise.reject(new Error('it has no terminal open here')))
  const onTyper = (t: Typer | null) => {
    typer.current = t
  }
  const pane = changesOpened && !ended && <ChangesTab a={a} list={changes} view={view} setView={setView} tick={tick} reload={() => setTick(n => n + 1)} isShown={isShown} type={typeNote} noteBlock={noteBlockOf(a)} />
  return { changes, pane, onTyper }
}

const Restart = ({ a, then }: { a: Agent; then?: () => void }) => {
  const [busy, once] = useOnce()
  return (
    <Button kind="main" disabled={busy} onClick={() => void once(() => actOn('POST /v1/agents/{agentId}/restart', { agentId: a.id })).then(then)}>
      {busy ? 'Restarting…' : 'Restart'}
    </Button>
  )
}

const StopButton = ({ a, stop }: { a: Agent; stop: (a: Agent) => Promise<void> }) => (
  <Button kind="danger" icon={stopIcon(a)} onClick={() => void stop(a)}>
    {stopWord(a)}
  </Button>
)

export function Agentview({ a, tab: first, visit, stop, ended = false, onShell, onTab }: { a: Agent; tab?: string; visit?: number; stop?: (a: Agent) => Promise<void>; ended?: boolean; onShell?: (open: boolean) => void; onTab?: (tab: PopTab) => void }) {
  const view = useAgentView()
  const main = mainTab(view)
  const [picked, setTabState] = useState(first)
  const tab = tabAt(picked, view)
  const setTab = (next: PopTab) => {
    setTabState(next)
    onTab?.(next)
  }
  useAdjust(() => {
    if (visit) setTabState(first)
  }, [visit])
  useEffect(() => {
    onShell?.(tab === 'shell')
    return () => onShell?.(false)
  }, [tab, a.id])
  const [details, setDetails] = useState(false)
  useEscape(() => setDetails(false))
  useAdjust(() => setDetails(false), [tab])
  const isDocked = tab !== 'changes' && tab !== 'diagrams'
  const diagrams = useGotFirst(First.Current, !ended, 'GET /v1/diagrams', { agentId: a.id })
  const s = ended && !a.isStopped ? STATE.ended : stateLook(a)
  const drawnLast = useRef<Diagram[] | null>(null)
  const now = diagrams.data ? diagrams.data.sessions.flatMap(x => x.diagrams) : null
  if (now) drawnLast.current = now
  const drawn = now ?? (ended ? (drawnLast.current ?? []) : null)
  const hasNone = drawn?.length === 0
  const { changes, pane, onTyper } = useChangesPane(a, tab === 'changes', ended)
  return (
    <>
      <section aria-label="Session" class="session">
        {stop && (
          <SessionHead
            look={s}
            a={a}
            sub={ended ? 'This agent has ended. Its shell stays open until you leave it.' : <Ages say={ago => [a.isStopped ? '' : whereOf(a), ago(ageOf(a))].filter(Boolean).join(' · ')} />}
            isDocked={isDocked}
            isOpen={details}
            onDetails={() => setDetails(d => !d)}
            main={ended ? null : a.isStopped ? <Restart a={a} /> : canStop(a) && <StopButton a={a} stop={stop} />}
            pop={<PopButton name={a.title} onClick={() => popAgent(a, tab)} />}
          />
        )}
        <Tabs
          label="Session views"
          at={tab}
          tabs={[
            { id: main, name: 'Chat' },
            { id: PopTab.Shell, name: 'Shell' },
            { id: PopTab.Changes, name: 'Changes', count: changes.data?.files.length, isExact: true, isOff: ended, title: ended ? 'This agent has ended. Its changes are in its folder.' : undefined },
            { id: PopTab.Diagrams, name: 'Diagrams', count: drawn?.length, isOff: hasNone, going: towardDiagrams, title: hasNone ? `${nameOf(a)} hasn’t drawn a diagram` : undefined },
          ]}
          onPick={setTab}
        />
        {(tab === main || tab === 'diagrams' || (tab === 'changes' && !ended)) && <AgentPane a={a} isShown={tab === main} ended={ended} onTyper={onTyper} />}
        {pane}
        {tab === 'shell' && <ShellTerminal a={a} onExit={() => setTab(main)} />}
        {tab === 'diagrams' && <SessionDiagrams agent={a} list={drawn ?? []} />}
      </section>
      {stop && (
        <Inspector isDocked={isDocked} isOpen={details} close={() => setDetails(false)}>
          <Details a={a} ended={ended} />
        </Inspector>
      )}
    </>
  )
}

type AgentPaneProps = AgentTerminalProps & { ended?: boolean }

export function AgentPane({ ended, ...props }: AgentPaneProps) {
  const view = useAgentView()
  const [isTerminal, setTerminal] = useState(false)
  useAdjust(() => setTerminal(false), [props.a.isStopped || ended])
  if (!view) return <div class="term" hidden={props.isShown === false} />
  return view === AgentView.Chat ? <ChatPane key={props.a.id} isTerminal={isTerminal} setTerminal={setTerminal} a={props.a} isShown={props.isShown} ended={ended} onTyper={props.onTyper} /> : <AgentTerminal key={props.a.id} {...props} />
}

const CHAT_AGAIN_MS = 5000

type ChatPaneProps = Omit<AgentPaneProps, 'onLeft'> & { isTerminal: boolean; setTerminal: (is: boolean) => void }

function ChatPane({ a, isShown = true, ended = false, onTyper, isTerminal, setTerminal }: ChatPaneProps) {
  const isOver = a.isStopped || ended
  useSync(() => {
    if (isOver || !onTyper) return null
    return offerTyper(onTyper, chatTyper(a.id), CHAT_AGAIN_MS)
  }, [a.id, isOver])
  const openTerminal = () => {
    claimTab(a.id, PopTab.Terminal)
    setTerminal(true)
  }
  if (!isTerminal || isOver) return <Chat a={a} isShown={isShown} ended={ended} onTerminal={openTerminal} />
  return (
    <div class="chat" hidden={!isShown}>
      <div class="chat-terminal-bar">
        <span class="sub grow">The agent’s own terminal</span>
        <Button size="small" icon={ICON.back} onClick={() => setTerminal(false)}>
          Back to chat
        </Button>
      </div>
      <AgentTerminal a={a} isShown={isShown} />
    </div>
  )
}

type AgentTerminalProps = { a: Agent; isShown?: boolean; onTyper?: (t: Typer | null) => void; onLeft?: () => void }

const OFFER_AGAIN_MS = 1000

function AgentTerminal(props: AgentTerminalProps) {
  const { a, isShown = true, onTyper } = props
  const { isMine, elsewhere } = useHold(a.id, isShown, a.formerIds)
  const isElsewhere = elsewhere !== null
  useEffect(() => {
    if (!isElsewhere || !onTyper) return
    return offerTyper(onTyper, typerElsewhere(a.id), OFFER_AGAIN_MS)
  }, [a.id, isElsewhere])
  if (elsewhere) return <Elsewhere agentId={a.id} at={elsewhere} isShown={isShown} />
  if (!isMine) return <div class="term" hidden={!isShown} />
  return <OwnTerminal {...props} />
}

type Argv = Got<'GET /v1/agents/{agentId}/terminal'>
function useArgv(agentId: string, kind: 'session' | 'shell', where = '', starts = () => {}): { argv: Argv | null; why: string; again: () => void } {
  const { isUp } = useLive()
  const [argv, setArgv] = useState<Argv | null>(null)
  const [why, setWhy] = useState('')
  const [n, setN] = useState(0)
  const again = () => setN(x => x + 1)
  useEffect(() => {
    let gone = false
    starts()
    setArgv(null)
    setWhy('')
    void send('GET /v1/agents/{agentId}/terminal', { agentId, kind }).then(r => {
      if (gone) return
      if (r.status === 200) setArgv(r.body)
      else setWhy(messageOf(r).message)
    })
    return () => {
      gone = true
    }
  }, [agentId, kind, where, n])
  useRetry(isUp, why !== '', again)
  return { argv, why, again }
}

function OwnTerminal({ a, isShown = true, onTyper, onLeft }: AgentTerminalProps) {
  const inSession = useRef(false)
  const where = `${a.isStopped}:${a.pane?.session ?? ''}:${a.pane?.window ?? ''}:${a.jobId ?? ''}`
  const { argv, why, again } = useArgv(a.id, 'session', where, () => {
    inSession.current = false
  })
  if (why)
    return (
      <div class="term term-says" hidden={!isShown}>
        <span class="sub">{why}</span>
        {a.isStopped && <Restart a={a} then={again} />}
      </div>
    )
  if (!argv) return <div class="term" hidden={!isShown} />
  return <Term argv={argv.argv} cwd={argv.cwd} isShown={isShown} keepsTyping onTyper={type => {
        setTyper(a.id, type)
        onTyper?.(type)
      }} onExit={onLeft && (() => onLeft())} onTitle={
        onLeft &&
        (t => {
          if (!isAgentView(t)) inSession.current = true
          else if (inSession.current) onLeft()
        })
      } />
}

function ShellTerminal({ a, onExit }: { a: Agent; onExit: () => void }) {
  const [id] = useState(a.id)
  const key = shellOf(id)
  const { isMine, elsewhere } = useHold(key, true)
  if (elsewhere) return <Elsewhere agentId={key} at={elsewhere} isShown />
  if (!isMine) return <div class="term" />
  return <OwnShell id={id} onExit={onExit} />
}

function OwnShell({ id, onExit }: { id: string; onExit: () => void }) {
  const { argv, why } = useArgv(id, 'shell')
  if (why)
    return (
      <div class="term term-says">
        <span class="sub">{why}</span>
      </div>
    )
  if (!argv) return <div class="term" />
  return (
    <Term
      argv={argv.argv}
      cwd={argv.cwd}
      keepsTyping
      onExit={code => {
        if (code === 0) onExit()
      }}
    />
  )
}

function CloseWhenMerged({ id, isOn }: { id: string; isOn: boolean }) {
  const [asked, setAsked] = useState<boolean | null>(null)
  const change = async (next: boolean) => {
    setAsked(next)
    await actOn('PUT /v1/agents/{agentId}/close-when-merged', { agentId: id }, { isOn: next })
    setAsked(null)
  }
  return (
    <Check on={asked ?? isOn} disabled={asked !== null} onChange={on => void change(on)} title="Closes this agent once it is idle and its open PRs are merged. Turn it off when more PRs are coming.">
      Close when merged
    </Check>
  )
}

function Details({ a, ended }: { a: Agent; ended: boolean }) {
  const ctx = Math.round(ctxPct(a))
  const terminal = useGotCurrent('GET /v1/terminal').data
  const tree = a.worktree?.split('/').at(-1)
  return (
    <>
      <OpenIn
        folder={a.cwd}
        terminal={
          !ended && (a.pane || a.jobId)
            ? { title: terminal?.problem ?? (terminal ? `Opens in ${terminal.name}` : undefined), onClick: () => void actOn('POST /v1/agents/{agentId}/go', { agentId: a.id }) }
            : undefined
        }
      />
      {!ended && typeof a.closesWhenMerged === 'boolean' && <CloseWhenMerged id={a.id} isOn={a.closesWhenMerged} />}
      <SessionFacts>
        <dt class="sub">Context</dt>
        <dd class="ctx">
          <span class={`ctx-bar ${ctx >= HIGH_CONTEXT ? 'high' : ''}`} aria-hidden="true">
            <span style={{ width: `${Math.min(100, ctx)}%` }} />
          </span>
          <span>{ctx}% used</span>
        </dd>
        <dt class="sub">Model</dt>
        <dd>{a.model ? modelName(a.model) : 'Default'}</dd>
        <dt class="sub">Runs</dt>
        <dd>{a.where || a.kind}</dd>
        <dt class="sub">Folder</dt>
        <dd class="mono" title={home(a.cwd)}>
          {home(a.worktree ? a.cwd.split('/.claude/worktrees/')[0] : a.cwd)}
        </dd>
        {a.branch && (
          <>
            <dt class="sub">Branch</dt>
            <dd class="mono">{a.branch}</dd>
          </>
        )}
        {tree && tree !== a.branch && (
          <>
            <dt class="sub">Worktree</dt>
            <dd class="mono">{tree}</dd>
          </>
        )}
      </SessionFacts>
      <WorkTree id={a.id} agent={a} tickets={a.tickets ?? []} prs={a.prs ?? []} ended={a.pastMonitors ?? []} />
    </>
  )
}
