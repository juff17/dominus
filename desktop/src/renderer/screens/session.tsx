import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, D, type PastAgent, type State, act, ago, ask, call, enc, go, home, messageOf, openAgent, opened, stopMonitor, useApi, useLive, useNav, usePinned, useSetting } from '../api.ts'
import { Empty, ICON, Icon, Ring, STATE, Search, useEscape } from '../ui.tsx'
import { AgentName, ageOf, ctxPct, nameOf, whereOf } from './board.tsx'
import { type ChangeView, type Changes, ChangesTab, changesPath } from './changes.tsx'
import { Term, type Typer } from './terminal.tsx'
import { type Diagram, SessionDiagrams } from './diagrams.tsx'
import { MonitorsPanel } from './monitorspanel.tsx'
import { PastGroup, PastView, pastMatches } from './past.tsx'
import { FIRST, folded } from '../fold.ts'

const GROUPS: [State, string][] = [
  ['needs', 'NEEDS YOU'],
  ['working', 'WORKING'],
  ['done', 'DONE'],
  ['idle', 'IDLE'],
]

const busy = (a: Agent) => a.state === 'working' || a.state === 'needs'
const canStop = (a: Agent) => !busy(a) && Boolean(a.pane || a.jobId)

const stopping = new Set<string>()
async function stopAgent(a: Agent, askFirst: boolean): Promise<void> {
  if (stopping.has(a.id)) return
  stopping.add(a.id)
  try {
    const how = a.pane && a.jobId ? 'tab+job' : a.pane ? 'tab' : 'job'
    const live = a.monitors.filter(m => m.state !== 'ended').length
    const also = live === 0 ? '' : live === 1 ? ' and its monitor' : ` and its ${live} monitors`
    if (how !== 'job' || askFirst) {
      const text = a.jobId ? `Stop background agent ${nameOf(a)}${also}? Its conversation is kept.` : `Close the tab of ${nameOf(a)}${also}?`
      if (!(await ask(text, a.jobId ? 'Stop' : 'Close', true, how === 'job' ? 'hub.askStopAgent' : undefined))) return
    }
    await act('POST', `/v1/agents/${enc(a.id)}/close`, { how })
  } finally {
    stopping.delete(a.id)
  }
}

export function Session() {
  const { snapshot } = useLive()
  const { route } = useNav()
  const [q, setQ] = useState('')
  const askFirst = useSetting('hub.askStopAgent') !== false
  const agents = (snapshot?.agents ?? []).filter(a => a.lane !== null || a.id === route.agentId)
  const a = usePinned(agents, 'agentId')
  const last = useRef<Agent | null>(null)
  if (a) last.current = a
  const [shellOf, setShellOf] = useState<string | null>(null)
  const held = !a && shellOf !== null && shellOf === route.agentId && last.current?.id === shellOf ? last.current : null
  const shown = a ?? held
  const history = useApi<{ agents: PastAgent[]; total: number }>('/v1/history')
  const lastPast = useRef<string | null>(null)
  if (!snapshot) return <Empty>Connecting to dominusd…</Empty>
  const ql = q.toLowerCase()
  const live = new Set(snapshot.agents.map(x => x.id))
  const past = (history.data?.agents ?? []).filter(p => !live.has(p.id))
  const pastShown = !shown && route.agentId ? past.find(p => p.id === route.agentId) : undefined
  if (pastShown) lastPast.current = pastShown.id
  return (
    <div class="page">
      <aside class="side" aria-label="Agents" style={{ width: 250, padding: '14px 10px' }}>
        <Search label="Find an agent" value={q} onInput={setQ} />
        {GROUPS.map(([state, name]) => {
          const rows = agents.filter(x => (x.lane ?? x.state) === state && (!ql || `${x.title} ${x.repo} ${x.branch ?? ''} ${x.prompt}`.toLowerCase().includes(ql)))
          if (!rows.length) return null
          return <AgentGroup key={state} state={state} name={name} rows={rows} selected={a?.id} isSearching={Boolean(ql)} askFirst={askFirst} />
        })}
        <PastGroup list={past.filter(p => pastMatches(p, ql))} total={past.length} selected={route.agentId} isSearching={Boolean(ql)} />
      </aside>
      {shown ? (
        <Agentview key={shown.id} a={shown} tab={route.tab} askFirst={askFirst} ended={!a} onShell={open => setShellOf(open ? shown.id : null)} />
      ) : pastShown ? (
        <PastView key={pastShown.id} p={pastShown} />
      ) : (
        <Empty>{!route.agentId ? 'No agents yet. Start one with New agent.' : route.agentId === lastPast.current ? 'Reopening it: it shows here once it starts.' : history.isLoading ? 'Loading…' : 'That agent has ended or was closed. Pick another on the left.'}</Empty>
      )}
      <MonitorsPanel agentId={shown?.id} />
    </div>
  )
}

function AgentGroup({ state, name, rows, selected, isSearching, askFirst }: { state: State; name: string; rows: Agent[]; selected?: string; isSearching: boolean; askFirst: boolean }) {
  const [isAll, setAll] = useState(false)
  const s = STATE[state]
  const { shown, hidden } = folded(rows, selected, isSearching || isAll)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <span style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color: s.color }}>{name}</span>
      {shown.map(r => (
        <div key={r.id} class={`x-row ${canStop(r) ? 'has-x' : ''}`}>
          <button type="button" class={`link row ${r.id === selected ? 'sel' : ''}`} data-agent={r.id} aria-current={r.id === selected ? 'page' : undefined} onClick={() => openAgent(r)} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 1, padding: '6px 8px', borderRadius: 8 }}>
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
            <button type="button" class="icon-btn row-x" aria-label={`${r.jobId ? 'Stop' : 'Close'} ${nameOf(r)}`} title={r.jobId ? 'Stop' : 'Close tab'} onClick={() => void stopAgent(r, askFirst)}>
              <Icon d={ICON.close} size={13} width={2} />
            </button>
          )}
        </div>
      ))}
      {!isSearching && (hidden > 0 || (isAll && rows.length > FIRST)) && (
        <button type="button" class="link more-btn" aria-expanded={isAll} onClick={() => setAll(!isAll)}>
          {isAll ? 'Show fewer' : `Show ${hidden} more`}
        </button>
      )}
    </div>
  )
}

const CHANGES_EVERY_MS = 8000

function noteBlockOf(a: Agent): string {
  if (a.isStopped) return `${nameOf(a)} is stopped: restart it to send it a note`
  if (a.need === 'permission' || a.need === 'question' || a.need === 'input') return `${nameOf(a)} is waiting on you: answer it in Terminal first`
  return ''
}

function Agentview({ a, tab: first, askFirst, ended = false, onShell }: { a: Agent; tab?: string; askFirst: boolean; ended?: boolean; onShell: (open: boolean) => void }) {
  const [tab, setTab] = useState(first === 'shell' || first === 'changes' || first === 'diagrams' ? first : 'terminal')
  useEffect(() => {
    onShell(tab === 'shell')
    return () => onShell(false)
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
  const ticket = useTicketOf(a)
  const typer = useRef<Typer | null>(null)
  const typeNote = (text: string): Promise<void> => (typer.current ? typer.current(text) : Promise.reject(new Error('it has no terminal open here')))
  return (
    <>
      <section aria-label="Session" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <header class="head" style={{ gap: 10, padding: '14px 18px 10px' }}>
          <span class="glyph-box" style={{ width: 26, height: 26, background: s.wash, color: s.color }}>
            {s.glyph}
          </span>
          <span style={{ display: 'flex', flexDirection: 'column' }}>
            <h1 style={{ fontSize: 17, lineHeight: '22px' }} data-testid="session-title">
              {a.title}
            </h1>
            {a.worktree && (
              <span class="sub" style={{ fontSize: 13 }} data-testid="session-worktree">
                ⑂ {a.worktree}
              </span>
            )}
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
              <button type="button" class="icon-btn" aria-label="Stop" title={a.jobId ? 'Stop' : 'Close tab'} onClick={() => void stopAgent(a, askFirst)} style={{ color: 'var(--red)' }}>
                <Icon d={ICON.stop} size={14} width={2} />
              </button>
            )
          )}
          <button type="button" class={`b b-line ${isDocked ? 'only-narrow' : ''}`} aria-expanded={details} onClick={() => setDetails(d => !d)}>
            <Icon d={ICON.panel} size={14} width={2} />
            Details
          </button>
        </header>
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
      <Inspector a={a} ticket={ticket} ended={ended} isDocked={isDocked} open={details} close={() => setDetails(false)} />
    </>
  )
}

function AgentTerminal({ a, isShown = true, onTyper }: { a: Agent; isShown?: boolean; onTyper?: (t: Typer | null) => void }) {
  const { isUp } = useLive()
  const [argv, setArgv] = useState<{ argv: string[]; cwd: string } | null>(null)
  const [why, setWhy] = useState('')
  const [n, setN] = useState(0)
  const where = `${a.pane?.session ?? ''}:${a.pane?.window ?? ''}:${a.jobId ?? ''}`
  useEffect(() => {
    let gone = false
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
  return <Term argv={argv.argv} cwd={argv.cwd} isShown={isShown} onTyper={onTyper} />
}

function ShellTerminal({ a, onExit }: { a: Agent; onExit: () => void }) {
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
      onExit={code => {
        if (code === 0) onExit()
      }}
    />
  )
}

type TicketView = {
  sessions: Record<string, { key: string; role: string; url: string | null }>
  tickets: { key: string; title: string }[]
}
type TicketOf = { key: string; role: string; url: string | null; title: string }

function useTicketOf(a: Agent): TicketOf | null {
  const view = useApi<TicketView>('/v1/tickets')
  const s = view.data?.sessions?.[a.id]
  if (!s) return null
  return { ...s, title: view.data?.tickets.find(t => t.key === s.key)?.title ?? '' }
}

const ROLE: Record<string, string> = { work: 'worker', review: 'reviewer', test: 'tester' }

function OpenRow({ icon, label, end, name, title, testId, onClick }: { icon: string; label: string; end?: string; name?: string; title?: string; testId?: string; onClick: () => void }) {
  return (
    <button type="button" class="link row open-row" aria-label={name} title={title ?? name} data-testid={testId} onClick={onClick}>
      <Icon d={icon} size={14} width={2} color="var(--subtext0)" />
      <span class="ellipsis grow">{label}</span>
      {end && (
        <span class="sub" style={{ fontSize: 12 }}>
          {end}
        </span>
      )}
    </button>
  )
}

function OpenList({ a, ticket, ended }: { a: Agent; ticket: TicketOf | null; ended: boolean }) {
  const terminal = useApi<{ name: string; problem: string | null }>('/v1/terminal').data
  return (
    <section aria-label="Open" style={{ display: 'flex', flexDirection: 'column' }}>
      <span class="sub" style={{ padding: '0 8px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
        OPEN
      </span>
      {ticket?.url && <OpenRow icon={ICON.tickets} label={ticket.key} end="Jira ↗" name={`Open ${ticket.key} in Jira`} onClick={() => void D().open.url(ticket.url as string).then(opened)} />}
      {(a.prs ?? []).map(p => {
        const isGitlab = p.forge === 'gl'
        const what = `${isGitlab ? 'MR' : 'PR'} ${p.ref}`
        return <OpenRow key={p.url} testId="session-pr" icon={ICON.pr} label={what} end={isGitlab ? 'GitLab ↗' : 'GitHub ↗'} name={`Open ${what}`} title={p.title ? `${what}: ${p.title}` : what} onClick={() => void D().open.url(p.url).then(opened)} />
      })}
      <OpenRow icon={ICON.code} label="Editor" onClick={() => void D().open.editor(a.cwd).then(opened)} />
      <OpenRow icon={ICON.folder} label="Open folder" onClick={() => void D().open.path(a.cwd).then(opened)} />
      {!ended && (a.pane || a.jobId) && (
        <OpenRow icon={ICON.terminal} label="Show in terminal" title={terminal?.problem ?? (terminal ? `Opens in ${terminal.name}` : undefined)} onClick={() => void act('POST', `/v1/agents/${enc(a.id)}/go`)} />
      )}
    </section>
  )
}

function Inspector({ a, ticket, ended, isDocked, open, close }: { a: Agent; ticket: TicketOf | null; ended: boolean; isDocked: boolean; open: boolean; close: () => void }) {
  const ctx = Math.round(ctxPct(a))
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
      <OpenList a={a} ticket={ticket} ended={ended} />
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
        {a.monitors.length ? (
          a.monitors.map(m => (
            <div key={m.key} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span class="ellipsis grow" style={{ fontSize: 12 }}>
                {m.description}
              </span>
              {m.state !== 'ended' && (
                <button type="button" class="b b-line" style={{ height: 24 }} onClick={() => void stopMonitor(m, nameOf(a))}>
                  Stop
                </button>
              )}
            </div>
          ))
        ) : (
          <span class="sub" style={{ fontSize: 12 }}>
            None on this session. Start one from Monitors.
          </span>
        )}
      </div>
      {ticket && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: 10, borderRadius: 10, background: 'var(--mantle)', border: '1px solid var(--surface0)' }}>
          <b>Ticket</b>
          <button type="button" class="link" onClick={() => go({ screen: 'tickets', id: ticket.key })} style={{ color: 'var(--patina)', fontWeight: 600 }}>
            {ticket.key} · {ROLE[ticket.role] ?? ticket.role}
          </button>
          {ticket.title && (
            <span class="sub" style={{ fontSize: 12 }}>
              {ticket.title}
            </span>
          )}
        </div>
      )}
    </aside>
  )
}
