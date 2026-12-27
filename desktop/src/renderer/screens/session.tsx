import { useEffect, useRef, useState } from 'preact/hooks'
import { modelName } from '../../../../backend/settings/models.ts'
import { type Agent, MonitorState, Need, Screen, type State, act, ago, ask, call, currentNav, enc, home, messageOf, openAgent, pin, useApi, useLive, useNav, useOnce, usePinned, useSetting } from '../api.ts'
import { useAdjust } from '../effects.ts'
import { Pill } from '../parts.tsx'
import { STATE } from '../states.ts'
import { Empty, HIGH_CONTEXT, ICON, Icon, Search, useEscape } from '../ui.tsx'
import { AgentName, Lane, ageOf, ctxPct, nameOf, whereOf } from './board.tsx'
import { type ChangeView, type Changes, ChangesTab, changesPath } from './changes.tsx'
import { isAgentView } from '../agentview.ts'
import { PopTab } from '../../main/popaddress.ts'
import { popAgent, popClicks, setTyper, shellOf, typerElsewhere, useHold } from '../windows.ts'
import { Elsewhere, PopButton } from './popout.tsx'
import { Term, type Typer } from './terminal.tsx'
import { type Diagram, SessionDiagrams } from './diagrams.tsx'
import { MonitorGroup } from './monitorgroup.tsx'
import { PastGroup, PastView, usePast, usePastAgent } from './past.tsx'
import { groupMax } from '../fold.ts'
import { inListOrder, nextAfter, settled } from '../lastsession.ts'
import { SideGroup } from '../sidegroup.tsx'
import { OpenIn, WorkTree } from './family.tsx'
import { Inspector, SessionFacts, SessionHead } from './sessionhead.tsx'

const ORDER: State[] = [Lane.Needs, Lane.Working, Lane.Done, Lane.Idle]

const canStop = (a: Agent) => Boolean(a.pane || a.jobId)

const stopping = new Set<string>()
export async function stopAgent(a: Agent, askFirst: boolean): Promise<boolean> {
  if (stopping.has(a.id)) return false
  stopping.add(a.id)
  try {
    const how = a.pane && a.jobId ? 'tab+job' : a.pane ? 'tab' : 'job'
    const live = a.monitors.filter(m => m.state !== MonitorState.Ended).length
    const also = live === 0 ? '' : live === 1 ? ' and its monitor' : ` and its ${live} monitors`
    const working = a.state === Lane.Working
    const mid = working ? ' mid-task' : ''
    if (how !== 'job' || askFirst || working) {
      const text = a.jobId ? `${stopWord(a).replace(' agent', ' background agent')} ${nameOf(a)}${also}${mid}? Its conversation is kept.` : `Close the tab of ${nameOf(a)}${also}${mid}?`
      if (!(await ask(text, stopWord(a), true, how === 'job' && !working ? 'hub.askStopAgent' : undefined))) return false
    }
    return (await act('POST', `/v1/agents/${enc(a.id)}/close`, { how })).isOk
  } finally {
    stopping.delete(a.id)
  }
}

export function Session() {
  const { snapshot } = useLive()
  const { route } = useNav()
  const [q, setQ] = useState('')
  const askFirst = useSetting('hub.askStopAgent') !== false
  const max = groupMax(useSetting('hub.limitGroups'), useSetting('hub.groupMax'))
  const agents = inListOrder(
    (snapshot?.agents ?? []).filter(a => a.lane !== null || a.id === route.agentId),
    ORDER,
  )
  const ql = q.toLowerCase()
  const matching = agents.filter(x => !ql || `${x.title} ${x.repo} ${x.branch ?? ''} ${x.prompt}`.toLowerCase().includes(ql))
  const listed = useRef({ agents, matching })
  listed.current = { agents, matching }
  const stop = async (x: Agent) => {
    const before = listed.current
    if (!(await stopAgent(x, askFirst))) return
    const { route: at } = currentNav()
    if (at.screen !== Screen.Session || at.agentId !== x.id) return
    const now = listed.current.agents
    const next = nextAfter(before.matching, x.id, now) ?? nextAfter(before.agents, x.id, now)
    if (next) void openAgent(next)
  }
  const a = usePinned(agents, 'agentId')
  const last = useRef<Agent | null>(null)
  if (a) last.current = a
  const [shellOf, setShellOf] = useState<string | null>(null)
  const held = !a && shellOf !== null && shellOf === route.agentId && last.current?.id === shellOf ? last.current : null
  const shown = a ?? held
  const past = usePast(q)
  const ended = usePastAgent(snapshot && !shown ? route.agentId : undefined, past.page?.agents ?? [])
  const found = shown || ended.past ? 'yes' : !snapshot || ended.isLoading ? 'loading' : 'no'
  useEffect(() => {
    const next = settled(route, found)
    if (next) pin(next)
  }, [route, found])
  const lastPast = useRef<string | null>(null)
  if (!snapshot) return <Empty>Connecting to dominusd…</Empty>
  const live = new Set(snapshot.agents.map(x => x.id))
  const pastShown = ended.past
  if (pastShown) lastPast.current = pastShown.id
  return (
    <div class="page">
      <aside class="side agents-side" aria-label="Agents">
        <Search label="Filter agents" value={q} onInput={setQ} />
        {ORDER.map(state => {
          const rows = matching.filter(x => (x.lane ?? x.state) === state)
          if (!rows.length) return null
          return <AgentGroup key={state} state={state} rows={rows} selected={a?.id} isSearching={Boolean(ql)} stop={stop} max={max} />
        })}
        <MonitorGroup ql={ql} max={max} />
        <PastGroup past={past} live={live} selected={route.agentId} />
      </aside>
      {shown ? (
        <Agentview key={shown.id} a={shown} tab={route.tab} visit={route.visit} stop={stop} ended={!a} onShell={open => setShellOf(open ? shown.id : null)} />
      ) : pastShown ? (
        <PastView key={pastShown.id} p={pastShown} />
      ) : (
        <Empty>{!route.agentId ? 'No agents yet. Start one with New agent.' : route.agentId === lastPast.current ? 'Reopening it: it shows here once it starts.' : ended.isLoading ? 'Reading the agent…' : 'This agent has ended. Pick another on the left.'}</Empty>
      )}
    </div>
  )
}

function AgentGroup({ state, rows, selected, isSearching, stop, max }: { state: State; rows: Agent[]; selected?: string; isSearching: boolean; stop: (a: Agent) => Promise<void>; max: number }) {
  const s = STATE[state]
  return (
    <SideGroup id={state} name={s.name} tone={s.tone} rows={rows} selected={selected} isSearching={isSearching} first={max}>
      {r => (
        <div key={r.id} class={`x-row ${canStop(r) ? 'has-x' : ''}`}>
          <button type="button" class={`link side-row agent-row ${r.id === selected ? 'sel' : ''}`} data-agent={r.id} aria-current={r.id === selected ? 'page' : undefined} {...popClicks(() => popAgent(r), () => void openAgent(r))}>
            <span class="agent-top">
              <span style={{ color: s.color }}>{(r.isStopped ? STATE.stopped : s).glyph}</span>
              <b class="ellipsis grow">
                <AgentName a={r} />
              </b>
              <span class="age">{ago(ageOf(r))}</span>
            </span>
            <span class="mono ellipsis sub agent-doing">{r.cmd || r.prompt.split('\n')[0]}</span>
          </button>
          {canStop(r) && (
            <button type="button" class="icon-btn small stops row-x" aria-label={`${stopWord(r).split(' ')[0]} ${nameOf(r)}`} title={stopWord(r)} onClick={() => void stop(r)}>
              <Icon d={stopIcon(r)} size={12} width={2.2} />
            </button>
          )}
        </div>
      )}
    </SideGroup>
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
    const t = setInterval(() => setTick(n => n + 1), CHANGES_EVERY_MS)
    return () => clearInterval(t)
  }, [isShown])
  const changes = useApi<Changes>(ended ? null : changesPath(a.id, view), [a.cmd, a.state, tick])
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
    <button type="button" class="b b-fill" disabled={busy} onClick={() => void once(() => act('POST', `/v1/agents/${enc(a.id)}/restart`)).then(then)}>
      {busy ? 'Restarting…' : 'Restart'}
    </button>
  )
}

const stopWord = (a: Pick<Agent, 'jobId' | 'failed' | 'pane'>): string => (!a.jobId ? 'Close tab' : a.failed && !a.pane ? 'Remove agent' : 'Stop agent')
const stopIcon = (a: Pick<Agent, 'jobId' | 'failed' | 'pane'>): string => (stopWord(a) === 'Stop agent' ? ICON.stop : ICON.close)

const StopButton = ({ a, stop }: { a: Agent; stop: (a: Agent) => Promise<void> }) => (
  <button type="button" class="b b-danger" onClick={() => void stop(a)}>
    <Icon d={stopIcon(a)} size={14} width={2} />
    {stopWord(a)}
  </button>
)

const tabOf = (tab: string | undefined): PopTab => Object.values(PopTab).find(t => t === tab) ?? PopTab.Terminal

export function Agentview({ a, tab: first, visit, stop, ended = false, onShell, onTab }: { a: Agent; tab?: string; visit?: number; stop?: (a: Agent) => Promise<void>; ended?: boolean; onShell?: (open: boolean) => void; onTab?: (tab: PopTab) => void }) {
  const [tab, setTabState] = useState(tabOf(first))
  const setTab = (next: PopTab) => {
    setTabState(next)
    onTab?.(next)
  }
  useAdjust(() => {
    if (visit) setTabState(tabOf(first))
  }, [visit])
  useEffect(() => {
    onShell?.(tab === 'shell')
    return () => onShell?.(false)
  }, [tab])
  const [details, setDetails] = useState(false)
  useEscape(() => setDetails(false))
  useAdjust(() => setDetails(false), [tab])
  const isDocked = tab !== 'changes' && tab !== 'diagrams'
  const diagrams = useApi<{ diagrams: Diagram[] }>(ended ? null : `/v1/agents/${enc(a.id)}/diagrams`)
  const s = a.isStopped ? STATE.stopped : STATE[a.state]
  const drawnLast = useRef<Diagram[] | null>(null)
  if (diagrams.data) drawnLast.current = diagrams.data.diagrams
  const drawn = diagrams.data?.diagrams ?? (ended ? (drawnLast.current ?? []) : null)
  const hasNone = drawn?.length === 0
  const { changes, pane, onTyper } = useChangesPane(a, tab === 'changes', ended)
  return (
    <>
      <section aria-label="Session" class="session">
        {stop && (
          <SessionHead
            look={s}
            a={a}
            sub={ended ? 'This agent has ended. Its shell stays open until you leave it.' : [a.isStopped ? '' : whereOf(a), s.name, ago(ageOf(a))].filter(Boolean).join(' · ')}
            isDocked={isDocked}
            isOpen={details}
            onDetails={() => setDetails(d => !d)}
            main={ended ? null : a.isStopped ? <Restart a={a} /> : canStop(a) && <StopButton a={a} stop={stop} />}
            pop={<PopButton name={a.title} onClick={() => popAgent(a, tab)} />}
          />
        )}
        <div role="tablist" aria-label="Session views" class="tabs">
          <button type="button" role="tab" class="tab" aria-selected={tab === 'terminal'} onClick={() => setTab('terminal')}>
            Terminal
          </button>
          <button type="button" role="tab" class="tab" aria-selected={tab === 'shell'} onClick={() => setTab('shell')}>
            Shell
          </button>
          <button type="button" role="tab" class="tab" aria-selected={tab === 'changes'} disabled={ended} title={ended ? 'This agent has ended. Its changes are in its folder.' : undefined} onClick={() => setTab('changes')}>
            Changes {changes.data && <Pill>{changes.data.files.length}</Pill>}
          </button>
          <button type="button" role="tab" class="tab" aria-selected={tab === 'diagrams'} disabled={hasNone} title={hasNone ? `${nameOf(a)} hasn’t drawn a diagram` : undefined} onClick={() => setTab('diagrams')}>
            Diagrams {drawn && <Pill>{drawn.length}</Pill>}
          </button>
        </div>
        {(tab === 'terminal' || tab === 'diagrams' || (tab === 'changes' && !ended)) && <AgentTerminal a={a} isShown={tab === 'terminal'} onTyper={onTyper} />}
        {pane}
        {tab === 'shell' && <ShellTerminal a={a} onExit={() => setTab('terminal')} />}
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

type AgentTerminalProps = { a: Agent; isShown?: boolean; onTyper?: (t: Typer | null) => void; onLeft?: () => void }

const OFFER_AGAIN_MS = 1000

export function AgentTerminal(props: AgentTerminalProps) {
  const { a, isShown = true, onTyper } = props
  const { isMine, elsewhere } = useHold(a.id, isShown)
  const isElsewhere = elsewhere !== null
  useEffect(() => {
    if (!isElsewhere) return
    let again: ReturnType<typeof setTimeout> | undefined
    const offer = () =>
      onTyper?.((text, o) =>
        typerElsewhere(a.id)(text, o).catch((err: unknown) => {
          again = setTimeout(offer, OFFER_AGAIN_MS)
          throw err
        }),
      )
    offer()
    return () => {
      clearTimeout(again)
      onTyper?.(null)
    }
  }, [a.id, isElsewhere])
  if (elsewhere) return <Elsewhere agentId={a.id} at={elsewhere} isShown={isShown} />
  if (!isMine) return <div class="term" hidden={!isShown} />
  return <OwnTerminal {...props} />
}

function OwnTerminal({ a, isShown = true, onTyper, onLeft }: AgentTerminalProps) {
  const { isUp } = useLive()
  const [argv, setArgv] = useState<{ argv: string[]; cwd: string } | null>(null)
  const [why, setWhy] = useState('')
  const [n, setN] = useState(0)
  const inSession = useRef(false)
  const where = `${a.pane?.session ?? ''}:${a.pane?.window ?? ''}:${a.jobId ?? ''}`
  useEffect(() => {
    let gone = false
    inSession.current = false
    setArgv(null)
    setWhy('')
    void call<{ argv: string[]; cwd: string }>('GET', `/v1/agents/${enc(a.id)}/terminal`).then(r => {
      if (gone) return
      if (r.status === 200) setArgv(r.body)
      else setWhy(messageOf(r).message)
    })
    return () => {
      gone = true
    }
  }, [a.id, a.isStopped, where, n])
  useAdjust(() => {
    if (isUp && why) setN(x => x + 1)
  }, [isUp])
  if (why)
    return (
      <div class="term term-says" hidden={!isShown}>
        <span class="sub">{why}</span>
        {a.isStopped && <Restart a={a} then={() => setN(x => x + 1)} />}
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

function ShellTerminal(props: { a: Agent; onExit: () => void }) {
  const key = shellOf(props.a.id)
  const { isMine, elsewhere } = useHold(key, true)
  if (elsewhere) return <Elsewhere agentId={key} at={elsewhere} isShown />
  if (!isMine) return <div class="term" />
  return <OwnShell {...props} />
}

function OwnShell({ a, onExit }: { a: Agent; onExit: () => void }) {
  const [argv, setArgv] = useState<{ argv: string[]; cwd: string } | null>(null)
  const [why, setWhy] = useState('')
  useEffect(() => {
    let gone = false
    void call<{ argv: string[]; cwd: string }>('GET', `/v1/agents/${enc(a.id)}/shell`).then(r => {
      if (gone) return
      if (r.status === 200) setArgv(r.body)
      else setWhy(messageOf(r).message)
    })
    return () => {
      gone = true
    }
  }, [a.id])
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

function Details({ a, ended }: { a: Agent; ended: boolean }) {
  const ctx = Math.round(ctxPct(a))
  const terminal = useApi<{ name: string; problem: string | null }>('/v1/terminal').data
  const tree = a.worktree?.split('/').at(-1)
  return (
    <>
      <OpenIn
        folder={a.cwd}
        terminal={
          !ended && (a.pane || a.jobId)
            ? { title: terminal?.problem ?? (terminal ? `Opens in ${terminal.name}` : undefined), onClick: () => void act('POST', `/v1/agents/${enc(a.id)}/go`) }
            : undefined
        }
      />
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
