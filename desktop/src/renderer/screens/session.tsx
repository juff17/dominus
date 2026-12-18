import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, MonitorState, Need, Screen, type State, act, ago, ask, call, currentNav, enc, home, messageOf, openAgent, pin, stopMonitor, useApi, useLive, useNav, usePinned, useSetting } from '../api.ts'
import { Empty, ICON, Icon, Ring, STATE, Search, useEscape } from '../ui.tsx'
import { AgentName, AgentWhere, Lane, ageOf, ctxPct, nameOf, whereOf } from './board.tsx'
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
import { OpenList, OpenRow } from './openlist.tsx'
import { type TicketOf, useTicketsOf } from './worklinks.ts'

const GROUPS: [State, string][] = [
  [Lane.Needs, 'NEEDS YOU'],
  [Lane.Working, 'WORKING'],
  [Lane.Done, 'DONE'],
  [Lane.Idle, 'IDLE'],
]

const ORDER = GROUPS.map(([state]) => state)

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
      const text = a.jobId ? `Stop background agent ${nameOf(a)}${also}${mid}? Its conversation is kept.` : `Close the tab of ${nameOf(a)}${also}${mid}?`
      if (!(await ask(text, a.jobId ? 'Stop' : 'Close', true, how === 'job' && !working ? 'hub.askStopAgent' : undefined))) return false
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
      <aside class="side" aria-label="Agents" style={{ width: 250, padding: '14px 10px' }}>
        <Search label="Find an agent" value={q} onInput={setQ} />
        {GROUPS.map(([state, name]) => {
          const rows = matching.filter(x => (x.lane ?? x.state) === state)
          if (!rows.length) return null
          return <AgentGroup key={state} state={state} name={name} rows={rows} selected={a?.id} isSearching={Boolean(ql)} stop={stop} max={max} />
        })}
        <MonitorGroup ql={ql} max={max} />
        <PastGroup past={past} live={live} selected={route.agentId} />
      </aside>
      {shown ? (
        <Agentview key={shown.id} a={shown} tab={route.tab} visit={route.visit} stop={stop} ended={!a} onShell={open => setShellOf(open ? shown.id : null)} />
      ) : pastShown ? (
        <PastView key={pastShown.id} p={pastShown} />
      ) : (
        <Empty>{!route.agentId ? 'No agents yet. Start one with New agent.' : route.agentId === lastPast.current ? 'Reopening it: it shows here once it starts.' : ended.isLoading ? 'Loading…' : 'That agent has ended or was closed. Pick another on the left.'}</Empty>
      )}
    </div>
  )
}

function AgentGroup({ state, name, rows, selected, isSearching, stop, max }: { state: State; name: string; rows: Agent[]; selected?: string; isSearching: boolean; stop: (a: Agent) => Promise<void>; max: number }) {
  const s = STATE[state]
  return (
    <SideGroup id={state} name={name} color={s.color} rows={rows} selected={selected} isSearching={isSearching} first={max}>
      {r => (
        <div key={r.id} class={`x-row ${canStop(r) ? 'has-x' : ''}`}>
          <button type="button" class={`link row ${r.id === selected ? 'sel' : ''}`} data-agent={r.id} aria-current={r.id === selected ? 'page' : undefined} {...popClicks(() => popAgent(r), () => void openAgent(r))} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 1, padding: '6px 8px', borderRadius: 8 }}>
            <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={{ color: s.color, fontSize: 11 }}>{r.isStopped ? '■' : s.glyph}</span>
              <span class="ellipsis grow" style={{ fontWeight: 600 }}>
                <AgentName a={r} />
              </span>
              <span class="sub age" style={{ fontSize: 11 }}>
                {ago(ageOf(r))}
              </span>
            </span>
            <span class="mono ellipsis sub" style={{ paddingLeft: 17, fontSize: 11 }}>
              {r.cmd || r.prompt.split('\n')[0]}
            </span>
          </button>
          {canStop(r) && (
            <button type="button" class="icon-btn row-x" aria-label={`${r.jobId ? 'Stop' : 'Close'} ${nameOf(r)}`} title={r.jobId ? 'Stop' : 'Close tab'} onClick={() => void stop(r)}>
              <Icon d={ICON.close} size={13} width={2} />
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
  if (a.need === Need.Permission || a.need === Need.Question || a.need === Need.Input) return `${nameOf(a)} is waiting on you: answer it in Terminal first`
  return ''
}

const tabOf = (tab: string | undefined): PopTab => Object.values(PopTab).find(t => t === tab) ?? PopTab.Terminal

export function Agentview({ a, tab: first, visit, stop, ended = false, onShell, onTab }: { a: Agent; tab?: string; visit?: number; stop?: (a: Agent) => Promise<void>; ended?: boolean; onShell?: (open: boolean) => void; onTab?: (tab: PopTab) => void }) {
  const [tab, setTabState] = useState(tabOf(first))
  const setTab = (next: PopTab) => {
    setTabState(next)
    onTab?.(next)
  }
  useEffect(() => {
    if (visit) setTabState(tabOf(first))
  }, [visit])
  useEffect(() => {
    onShell?.(tab === 'shell')
    return () => onShell?.(false)
  }, [tab])
  const [details, setDetails] = useState(false)
  useEscape(() => setDetails(false))
  useEffect(() => setDetails(false), [tab])
  const isDocked = tab !== 'changes' && tab !== 'diagrams'
  const diagrams = useApi<{ diagrams: Diagram[] }>(ended ? null : `/v1/agents/${enc(a.id)}/diagrams`)
  const s = a.isStopped ? STATE.stopped : STATE[a.state]
  const ndiagrams = diagrams.data?.diagrams.length ?? 0
  const [view, setView] = useState<ChangeView>({ space: false })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (tab !== 'changes') return
    const t = setInterval(() => setTick(n => n + 1), CHANGES_EVERY_MS)
    return () => clearInterval(t)
  }, [tab])
  const changes = useApi<Changes>(ended ? null : changesPath(a.id, view), [a.cmd, a.state, tick])
  const [changesOpened, setChangesOpened] = useState(tab === 'changes')
  if (tab === 'changes' && !changesOpened) setChangesOpened(true)
  const tickets = useTicketsOf(a.id)
  const typer = useRef<Typer | null>(null)
  const typeNote = (text: string): Promise<void> => (typer.current ? typer.current(text) : Promise.reject(new Error('it has no terminal open here')))
  return (
    <>
      <section aria-label="Session" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        {stop && <header class="head" style={{ gap: 10, padding: '14px 18px 10px' }}>
          <span class="glyph-box" style={{ width: 26, height: 26, background: s.wash, color: s.color }}>
            {s.glyph}
          </span>
          <span style={{ display: 'flex', flexDirection: 'column' }}>
            <h1 style={{ fontSize: 17, lineHeight: '22px' }} data-testid="session-title">
              {a.title}
            </h1>
            <span style={{ fontSize: 15 }} data-testid="session-where">
              <AgentWhere a={a} />
            </span>
            <span class="sub" style={{ fontSize: 12 }}>
              {ended ? 'ended · its shell stays open until you leave it' : `${whereOf(a)} · ${s.name} · ${ago(ageOf(a))}`}
            </span>
          </span>
          <span class="grow" />
          {ended ? null : a.isStopped ? (
            <button type="button" class="b b-accent" onClick={() => void act('POST', `/v1/agents/${enc(a.id)}/restart`)}>
              Restart
            </button>
          ) : (
            canStop(a) && (
              <button type="button" class="b b-danger" onClick={() => void stop(a)}>
                <Icon d={a.jobId ? ICON.stop : ICON.close} size={16} width={2.4} />
                {a.jobId ? 'Stop agent' : 'Close tab'}
              </button>
            )
          )}
          <button type="button" class={`b b-line ${isDocked ? 'only-narrow' : ''}`} aria-expanded={details} onClick={() => setDetails(d => !d)}>
            <Icon d={ICON.panel} size={14} width={2} />
            Details
          </button>
          <PopButton name={a.title} onClick={() => popAgent(a, tab)} />
        </header>}
        <div role="tablist" aria-label="Session views" class="tabs" style={{ padding: '0 18px' }}>
          <button type="button" role="tab" class="tab" aria-selected={tab === 'terminal'} onClick={() => setTab('terminal')}>
            Terminal
          </button>
          <button type="button" role="tab" class="tab" aria-selected={tab === 'shell'} onClick={() => setTab('shell')}>
            Shell
          </button>
          <button type="button" role="tab" class="tab" aria-selected={tab === 'changes'} disabled={ended} title={ended ? 'It has ended: its changes are in its folder' : undefined} onClick={() => setTab('changes')}>
            Changes {changes.data && <span class="pill">{changes.data.files.length}</span>}
          </button>
          <button type="button" role="tab" class="tab" aria-selected={tab === 'diagrams'} disabled={!!diagrams.data && ndiagrams === 0} title={diagrams.data && ndiagrams === 0 ? `${nameOf(a)} hasn't drawn a diagram` : undefined} onClick={() => setTab('diagrams')}>
            Diagrams <span class="pill">{ndiagrams}</span>
          </button>
        </div>
        {(tab === 'terminal' || tab === 'diagrams' || (tab === 'changes' && !ended)) && <AgentTerminal a={a} isShown={tab === 'terminal'} onTyper={t => {
              typer.current = t
            }} />}
        {changesOpened && !ended && <ChangesTab a={a} list={changes} view={view} setView={setView} tick={tick} reload={() => setTick(n => n + 1)} isShown={tab === 'changes'} type={typeNote} noteBlock={noteBlockOf(a)} />}
        {tab === 'shell' && <ShellTerminal a={a} onExit={() => setTab('terminal')} />}
        {tab === 'diagrams' && <SessionDiagrams agent={a} list={diagrams.data?.diagrams ?? []} />}
      </section>
      {stop && <Inspector a={a} tickets={tickets} ended={ended} isDocked={isDocked} open={details} close={() => setDetails(false)} />}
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
  useEffect(() => {
    if (isUp && why) setN(x => x + 1)
  }, [isUp])
  if (why)
    return (
      <div class="term" hidden={!isShown} style={{ display: isShown ? 'flex' : 'none', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 10 }}>
        <span class="sub">{why}</span>
        {a.isStopped && (
          <button type="button" class="b b-accent" onClick={() => void act('POST', `/v1/agents/${enc(a.id)}/restart`).then(() => setN(x => x + 1))}>
            Restart
          </button>
        )}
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
      <div class="term" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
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

function Inspector({ a, tickets, ended, isDocked, open, close }: { a: Agent; tickets: TicketOf[]; ended: boolean; isDocked: boolean; open: boolean; close: () => void }) {
  const ctx = Math.round(ctxPct(a))
  const terminal = useApi<{ name: string; problem: string | null }>('/v1/terminal').data
  const { snapshot } = useLive()
  const session = (id: string) => snapshot?.agents.find(x => x.id === id)
  const showSession = (id: string) => {
    const to = session(id)
    if (to) void openAgent(to)
  }
  const author = a.openedBy
  const watchers = a.watchers ?? []
  return (
    <aside class={`stack inspector ${isDocked ? '' : 'floating'} ${open ? 'open drawer' : ''}`} aria-label="Inspector">
      <button type="button" class={`icon-btn ${isDocked ? 'only-narrow' : ''}`} aria-label="Hide details" onClick={close} style={{ position: 'absolute', top: 10, right: 10 }}>
        <Icon d={ICON.close} size={14} width={2} />
      </button>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <Ring pct={ctx} size={64} stroke={6} label />
        <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <b>Context</b>
          <span class="sub" style={{ fontSize: 12 }}>
            {ctx}% used
          </span>
        </span>
      </div>
      <OpenList tickets={tickets} prs={a.prs ?? []} folder={a.cwd}>
        {author && <OpenRow icon={ICON.session} label={`Opened by ${author.title}`} name={`Open ${author.title}, the session that opened this PR`} onClick={() => showSession(author.id)} />}
        {!ended && (a.pane || a.jobId) && (
          <OpenRow icon={ICON.terminal} label="Show in terminal" title={terminal?.problem ?? (terminal ? `Opens in ${terminal.name}` : undefined)} onClick={() => void act('POST', `/v1/agents/${enc(a.id)}/go`)} />
        )}
      </OpenList>
      <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '76px minmax(0, 1fr)', gap: '7px 10px', fontSize: 12.5 }}>
        <dt class="sub">Model</dt>
        <dd style={{ margin: 0 }}>{a.model || 'default'}</dd>
        <dt class="sub">Runs</dt>
        <dd style={{ margin: 0 }}>{a.where || a.kind}</dd>
        <dt class="sub">Folder</dt>
        <dd class="mono" style={{ margin: 0, fontSize: 11.5, wordBreak: 'break-all' }}>
          {home(a.cwd)}
        </dd>
        {a.branch && (
          <>
            <dt class="sub">Branch</dt>
            <dd class="mono" style={{ margin: 0, fontSize: 11.5 }}>
              {a.branch}
            </dd>
          </>
        )}
        {a.worktree && (
          <>
            <dt class="sub">Worktree</dt>
            <dd class="mono" style={{ margin: 0, fontSize: 11.5, wordBreak: 'break-all' }}>
              {home(a.worktree)}
            </dd>
          </>
        )}
      </dl>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <b>Monitors</b>
        {a.monitors.length || watchers.length ? (
          <>
            {a.monitors.map(m => (
              <div key={m.key} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span class="ellipsis grow" style={{ fontSize: 12 }}>
                  {m.description}
                </span>
                {m.state !== MonitorState.Ended && (
                  <button type="button" class="b b-line" style={{ height: 24 }} onClick={() => void stopMonitor(m, nameOf(a))}>
                    Stop
                  </button>
                )}
              </div>
            ))}
            {watchers.map(w => (
              <div key={w.key} data-testid="session-watcher" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button type="button" class="link grow" title={`Open ${w.agentTitle}`} onClick={() => showSession(w.agentId)} style={{ display: 'flex', flexDirection: 'column', minWidth: 0, textAlign: 'left' }}>
                  <span class="ellipsis" style={{ fontSize: 12 }}>
                    {w.description}
                  </span>
                  <span class="ellipsis sub" style={{ fontSize: 11 }}>
                    in {w.agentTitle}
                  </span>
                </button>
                {w.state !== MonitorState.Ended && (
                  <button type="button" class="b b-line" style={{ height: 24 }} onClick={() => void stopMonitor(w, w.agentTitle)}>
                    Stop
                  </button>
                )}
              </div>
            ))}
          </>
        ) : (
          <span class="sub" style={{ fontSize: 12 }}>
            None on this session. Start one from Monitors.
          </span>
        )}
      </div>
    </aside>
  )
}
