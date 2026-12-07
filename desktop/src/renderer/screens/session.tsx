// Session: the agents down the side, the chosen one's live terminal, and
// what it runs with.

import { useEffect, useRef, useState } from 'preact/hooks'
import { type Agent, D, type State, act, ago, ask, call, enc, go, home, messageOf, openAgent, opened, stopMonitor, useApi, useLive, useNav, usePinned, useSetting } from '../api.ts'
import { Empty, ICON, Icon, Ring, STATE, Search, useEscape } from '../ui.tsx'
import { AgentName, ageOf, ctxPct, nameOf, whereOf } from './board.tsx'
import { type ChangeView, type Changes, ChangesTab, changesPath } from './changes.tsx'
import { Term, type Typer } from './terminal.tsx'

const GROUPS: [State, string][] = [
  ['needs', 'NEEDS YOU'],
  ['working', 'WORKING'],
  ['done', 'DONE'],
  ['idle', 'IDLE'],
]

// Only a Done or Idle agent closes: a busy one would
// lose what it's doing. One outside the layout closes where it runs.
const busy = (a: Agent) => a.state === 'working' || a.state === 'needs'
const canStop = (a: Agent) => !busy(a) && Boolean(a.pane || a.jobId)

// Stop in the header and × on a row: dominusd's close (services/agents.ts
// closeQuestion), monitors and all. Settings › App › Hub › Ask before
// stopping a background agent turns the question off for a background
// agent; a tab that closes takes its scrollback, so that always asks.
// One stop at a time per agent: a double click would run claude stop twice,
// and the second's failure would cover the first one's word. Once it's
// done another may go: on a stopped agent it stops it for good.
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
    // The way the question said it would close: dominusd refuses another.
    await act('POST', `/v1/agents/${enc(a.id)}/close`, { how })
  } finally {
    stopping.delete(a.id)
  }
}

export function Session() {
  const { snapshot } = useLive()
  const { route } = useNav()
  const [q, setQ] = useState('')
  // Asks until Settings says not to, and while the settings are still coming.
  const askFirst = useSetting('hub.askStopAgent') !== false
  // The board's lanes: a watcher that needs you is listed, as on the board.
  const agents = (snapshot?.agents ?? []).filter(a => a.lane !== null || a.id === route.agentId)
  // The agent asked for, and only it: one that ended doesn't hand its live
  // terminal, keys and all, to whichever agent is first, and opened with
  // none named, the first is pinned into the route at once.
  const a = usePinned(agents, 'agentId')
  // An agent that ends (quit in its tab) while its shell shows keeps its
  // view, and the shell, until you leave: the shell may run a dev server.
  // One closed, here or elsewhere, takes its shell with it, which ends
  // the view's terminal and so the view.
  const last = useRef<Agent | null>(null)
  if (a) last.current = a
  const [shellOf, setShellOf] = useState<string | null>(null)
  const held = !a && shellOf !== null && shellOf === route.agentId && last.current?.id === shellOf ? last.current : null
  const shown = a ?? held
  if (!snapshot) return <Empty>Connecting to dominusd…</Empty>
  const ql = q.toLowerCase()
  return (
    <div class="page">
      <aside class="side" aria-label="Agents" style={{ width: 250, padding: '14px 10px' }}>
        <Search label="Find an agent" value={q} onInput={setQ} />
        {GROUPS.map(([state, name]) => {
          const rows = agents.filter(x => (x.lane ?? x.state) === state && (!ql || `${x.title} ${x.repo} ${x.branch ?? ''} ${x.prompt}`.toLowerCase().includes(ql)))
          if (!rows.length) return null
          const s = STATE[state]
          return (
            <div key={state} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color: s.color }}>{name}</span>
              {rows.map(r => (
                <div key={r.id} class={`x-row ${canStop(r) ? 'has-x' : ''}`}>
                  <button type="button" class={`link row ${r.id === a?.id ? 'sel' : ''}`} data-agent={r.id} aria-current={r.id === a?.id ? 'page' : undefined} onClick={() => openAgent(r)} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 1, padding: '6px 8px', borderRadius: 8 }}>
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
            </div>
          )
        })}
      </aside>
      {shown ? <Agentview key={shown.id} a={shown} tab={route.tab} askFirst={askFirst} ended={!a} onShell={open => setShellOf(open ? shown.id : null)} /> : <Empty>{route.agentId ? 'That agent has ended or was closed. Pick another on the left.' : 'No agents yet. Start one with New agent.'}</Empty>}
    </div>
  )
}

// How often Changes reads git again while it shows, besides after each of
// the agent's tool calls: an edit made elsewhere shows within this.
const CHANGES_EVERY_MS = 8000

// Why a note can't be typed into the agent now, or ''. A permission prompt
// or a question on its screen would take the Enter as its answer.
function noteBlockOf(a: Agent): string {
  if (a.isStopped) return `${nameOf(a)} is stopped: restart it to send it a note`
  // A dialog it couldn't pin to one tool call reads as input: Enter would
  // answer that too.
  if (a.need === 'permission' || a.need === 'question' || a.need === 'input') return `${nameOf(a)} is waiting on you: answer it in Terminal first`
  return ''
}

function Agentview({ a, tab: first, askFirst, ended = false, onShell }: { a: Agent; tab?: string; askFirst: boolean; ended?: boolean; onShell: (open: boolean) => void }) {
  const [tab, setTab] = useState(first === 'shell' || first === 'changes' ? first : 'terminal')
  // Leaving the shell only lets go of it: it's the agent's terminal on the
  // tab server (ShellTerminal), so the Shell tab again finds it as it was.
  useEffect(() => {
    onShell(tab === 'shell')
    return () => onShell(false)
  }, [tab])
  // In a narrow window the Inspector is folded away (app.css .inspector)
  // and shows over the terminal while this is on.
  const [details, setDetails] = useState(false)
  useEscape(() => setDetails(false))
  // An ended agent's view, held for its shell, has no diagrams to read: the
  // 404 would show as a failed read.
  const diagrams = useApi<{ diagrams: unknown[] }>(ended ? null : `/v1/agents/${enc(a.id)}/diagrams`)
  const s = a.isStopped ? STATE.stopped : STATE[a.state]
  const ndiagrams = diagrams.data?.diagrams.length ?? 0
  // What the agent changed, read again after each of its tool calls and,
  // while the tab shows, every few seconds. Its count is the tab's.
  const [view, setView] = useState<ChangeView>({ space: false })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (tab !== 'changes') return
    const t = setInterval(() => setTick(n => n + 1), CHANGES_EVERY_MS)
    return () => clearInterval(t)
  }, [tab])
  const changes = useApi<Changes>(ended ? null : changesPath(a.id, view), [a.cmd, a.state, tick])
  // Changes stays put once opened, so going back finds the same file; the
  // agent's terminal runs on behind it, for notes to be typed into.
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
              {/* How long it's been as it is, counted as its card counts it (ageOf). */}
              {ended ? 'ended · its shell stays open until you leave it' : `${whereOf(a)} · ${s.name} · ${ago(ageOf(a))}`}
            </span>
          </span>
          {a.worktree && a.branch && <span class="chip" style={{ color: 'var(--text)' }}>⑂ {a.branch}</span>}
          {!a.worktree && a.branch && <span class="chip" style={{ color: 'var(--text)' }}>⎇ {a.branch}</span>}
          <span class="grow" />
          {ticket?.url && (
            <button type="button" class="b b-line" aria-label={`Open ${ticket.key} in Jira`} title={`Open ${ticket.key} in Jira`} onClick={() => void D().open.url(ticket.url as string).then(opened)}>
              Jira ↗
            </button>
          )}
          <button type="button" class="b b-line" onClick={() => void D().open.path(a.cwd).then(opened)}>
            Open folder
          </button>
          <button type="button" class="b b-line" onClick={() => void D().open.editor(a.cwd).then(opened)}>
            Editor
          </button>
          {tab !== 'changes' && (
            <button type="button" class="b b-line only-narrow" aria-expanded={details} onClick={() => setDetails(d => !d)}>
              Details
            </button>
          )}
          {ended ? null : a.pane && (
            <button type="button" class="b b-line" onClick={() => void act('POST', `/v1/agents/${enc(a.id)}/go`)}>
              Show in Ghostty
            </button>
          )}
          {ended ? null : a.isStopped ? (
            <button type="button" class="b b-accent" onClick={() => void act('POST', `/v1/agents/${enc(a.id)}/restart`)}>
              Restart
            </button>
          ) : (
            // Only a Done or Idle agent closes.
            <button
              type="button"
              class="b b-danger"
              disabled={!canStop(a)}
              title={busy(a) ? 'Only Done and Idle agents close from here' : !a.pane && !a.jobId ? 'It runs outside the hub: close it where it runs' : undefined}
              onClick={() => void stopAgent(a, askFirst)}
            >
              Stop
            </button>
          )}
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
          {/* With none drawn there is nothing of this agent's to open. */}
          <button type="button" role="tab" class="tab" aria-selected="false" disabled={!!diagrams.data && ndiagrams === 0} title={diagrams.data && ndiagrams === 0 ? `${nameOf(a)} hasn't drawn a diagram` : undefined} onClick={() => go({ screen: 'diagrams', agentId: a.id })}>
            Diagrams <span class="pill">{ndiagrams}</span>
          </button>
        </div>
        {(tab === 'terminal' || (tab === 'changes' && !ended)) && <AgentTerminal a={a} isShown={tab === 'terminal'} onTyper={t => {
              typer.current = t
            }} />}
        {changesOpened && !ended && <ChangesTab a={a} list={changes} view={view} setView={setView} tick={tick} reload={() => setTick(n => n + 1)} isShown={tab === 'changes'} type={typeNote} noteBlock={noteBlockOf(a)} />}
        {/* An exit typed there ends the shell, and the tab with it; one
            that failed stays up, to show why. */}
        {tab === 'shell' && <ShellTerminal a={a} onExit={() => setTab('terminal')} />}
      </section>
      {/* Changes takes the width the Inspector would: a diff needs it. */}
      {tab !== 'changes' && <Inspector a={a} ticket={ticket} open={details} close={() => setDetails(false)} />}
    </>
  )
}

function AgentTerminal({ a, isShown = true, onTyper }: { a: Agent; isShown?: boolean; onTyper?: (t: Typer | null) => void }) {
  const { isUp } = useLive()
  const [argv, setArgv] = useState<{ argv: string[]; cwd: string } | null>(null)
  const [why, setWhy] = useState('')
  const [n, setN] = useState(0)
  // Asked again when what it attaches to changes (the tab it's in, its job),
  // so it never shows another tab the old one's session fell to. A terminal
  // that's up needs no dominusd: one dropping leaves it be. One that
  // couldn't be had is asked for again once dominusd answers.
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

// The Shell tab: the agent's own terminal on the tab server (bin/dominus-term),
// made in its folder the first time. Leaving lets go of it and what runs in it carries on;
// closing the agent ends it. Asked for once per opening: the folder it was
// made in stays its own, as the agent moves on (EnterWorktree).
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

// The ticket the Tickets screen started this agent on, as its worker,
// reviewer or tester; null for any other agent, one that ran
// /dominus:ticket-work itself included. dominusd keeps the link while the
// agent is listed, so it holds after the ticket leaves the board. The title
// is the board's, '' off it.
function useTicketOf(a: Agent): TicketOf | null {
  const view = useApi<TicketView>('/v1/tickets')
  const s = view.data?.sessions?.[a.id]
  if (!s) return null
  return { ...s, title: view.data?.tickets.find(t => t.key === s.key)?.title ?? '' }
}

const ROLE: Record<string, string> = { work: 'worker', review: 'reviewer', test: 'tester' }

function Inspector({ a, ticket, open, close }: { a: Agent; ticket: TicketOf | null; open: boolean; close: () => void }) {
  const ctx = Math.round(ctxPct(a))
  return (
    <aside class={`stack inspector ${open ? 'open drawer' : ''}`} aria-label="Inspector">
      {/* Over the terminal it hides the Details button that opened it. */}
      <button type="button" class="icon-btn only-narrow" aria-label="Hide details" onClick={close} style={{ position: 'absolute', top: 10, right: 10 }}>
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
