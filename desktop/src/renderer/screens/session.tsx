// Session: the agents down the side, the chosen one's live terminal or
// transcript, and what it runs with.

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { type Agent, D, type State, act, ago, ask, call, enc, go, home, messageOf, openAgent, say, stopMonitor, useApi, useLive, useNav } from '../api.ts'
import { Empty, Ring, STATE, Search } from '../ui.tsx'
import { nameOf, whereOf } from './board.tsx'
import { Term } from './terminal.tsx'

const GROUPS: [State, string][] = [
  ['needs', 'NEEDS YOU'],
  ['working', 'WORKING'],
  ['done', 'DONE'],
  ['idle', 'IDLE'],
]

export function Session() {
  const { snapshot } = useLive()
  const { route } = useNav()
  const [q, setQ] = useState('')
  if (!snapshot) return <Empty>Connecting to dominusd…</Empty>
  const agents = snapshot.agents.filter(a => !a.isWatcher || a.id === route.agentId)
  const a = snapshot.agents.find(x => x.id === route.agentId) ?? agents[0]
  const ql = q.toLowerCase()
  return (
    <div class="page">
      <aside class="side" aria-label="Agents" style={{ width: 250, padding: '14px 10px' }}>
        <Search label="Find an agent" value={q} onInput={setQ} />
        {GROUPS.map(([state, name]) => {
          const rows = agents.filter(x => x.state === state && (!ql || `${x.title} ${x.repo} ${x.branch ?? ''} ${x.prompt}`.toLowerCase().includes(ql)))
          if (!rows.length) return null
          const s = STATE[state]
          return (
            <div key={state} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ padding: '4px 8px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color: s.color }}>{name}</span>
              {rows.map(r => (
                <button type="button" key={r.id} class={`link row ${r.id === a?.id ? 'sel' : ''}`} data-agent={r.id} aria-current={r.id === a?.id ? 'page' : undefined} onClick={() => openAgent(r)} style={{ display: 'flex', flexDirection: 'column', gap: 1, padding: '6px 8px', borderRadius: 8 }}>
                  <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span style={{ color: s.color, fontSize: 11 }}>{r.isStopped ? '■' : s.glyph}</span>
                    <span class="ellipsis grow" style={{ fontWeight: 600 }}>
                      {nameOf(r)}
                    </span>
                    <span class="sub" style={{ fontSize: 11 }}>
                      {ago(r.stateSince)}
                    </span>
                  </span>
                  <span class="mono ellipsis sub" style={{ paddingLeft: 17, fontSize: 11 }}>
                    {r.cmd || r.prompt.split('\n')[0]}
                  </span>
                </button>
              ))}
            </div>
          )
        })}
      </aside>
      {a ? <Agentview key={a.id} a={a} tab={route.tab} /> : <Empty>No agents yet. Start one with New agent.</Empty>}
    </div>
  )
}

function Agentview({ a, tab: first }: { a: Agent; tab?: string }) {
  const [tab, setTab] = useState(first === 'transcript' ? 'transcript' : first === 'shell' ? 'shell' : 'terminal')
  const diagrams = useApi<{ diagrams: unknown[] }>(`/v1/agents/${enc(a.id)}/diagrams`)
  const s = a.isStopped ? STATE.stopped : STATE[a.state]
  const ndiagrams = diagrams.data?.diagrams.length ?? 0
  const stop = async () => {
    // The hub's own question (hub/board.ts closeQuestion), monitors and all.
    const live = a.monitors.filter(m => m.state !== 'ended').length
    const also = live === 0 ? '' : live === 1 ? ' and its monitor' : ` and its ${live} monitors`
    if (!(await ask(a.jobId ? `Stop background agent ${nameOf(a)}${also}? Its conversation is kept.` : `Close the tab of ${nameOf(a)}${also}?`, a.jobId ? 'Stop' : 'Close', true))) return
    await act('POST', `/v1/agents/${enc(a.id)}/close`)
  }
  const opened = (why: string) => why && say({ isOk: false, message: why })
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
            <span class="sub" style={{ fontSize: 12 }}>
              {/* since is when it came to this state, not when it started. */}
              {whereOf(a)} · {s.name} · {ago(a.since)}
            </span>
          </span>
          {a.worktree && a.branch && <span class="chip" style={{ color: 'var(--text)' }}>⑂ {a.branch}</span>}
          {!a.worktree && a.branch && <span class="chip" style={{ color: 'var(--text)' }}>⎇ {a.branch}</span>}
          <span class="grow" />
          <button type="button" class="b b-line" onClick={() => void D().open.path(a.cwd).then(opened)}>
            Open folder
          </button>
          <button type="button" class="b b-line" onClick={() => void D().open.editor(a.cwd).then(opened)}>
            Editor
          </button>
          <button type="button" class="b b-line" onClick={() => setTab('shell')}>
            Shell here
          </button>
          {a.pane && (
            <button type="button" class="b b-line" onClick={() => void act('POST', `/v1/agents/${enc(a.id)}/go`)}>
              Show in Ghostty
            </button>
          )}
          {a.isStopped ? (
            <button type="button" class="b b-accent" onClick={() => void act('POST', `/v1/agents/${enc(a.id)}/restart`)}>
              Restart
            </button>
          ) : (
            // Like x in the hub, only a Done or Idle agent closes: a busy one
            // would lose what it's doing.
            <button type="button" class="b b-danger" disabled={a.state === 'working' || a.state === 'needs'} title={a.state === 'working' || a.state === 'needs' ? 'Only Done and Idle agents close from here' : undefined} onClick={() => void stop()}>
              Stop
            </button>
          )}
        </header>
        <div role="tablist" aria-label="Session views" class="tabs" style={{ padding: '0 18px' }}>
          {(
            [
              ['terminal', 'Terminal'],
              ['transcript', 'Transcript'],
            ] as const
          ).map(([id, name]) => (
            <button key={id} type="button" role="tab" class="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
              {name}
            </button>
          ))}
          {tab === 'shell' && (
            <button type="button" role="tab" class="tab" aria-selected="true">
              Shell
            </button>
          )}
          {/* With none drawn there is nothing of this agent's to open. */}
          <button type="button" role="tab" class="tab" aria-selected="false" disabled={!!diagrams.data && ndiagrams === 0} title={diagrams.data && ndiagrams === 0 ? `${nameOf(a)} hasn't drawn a diagram` : undefined} onClick={() => go({ screen: 'diagrams', agentId: a.id })}>
            Diagrams <span class="pill">{ndiagrams}</span>
          </button>
        </div>
        {tab === 'terminal' && <AgentTerminal a={a} />}
        {tab === 'shell' && <Term argv={[]} cwd={a.cwd} />}
        {tab === 'transcript' && <Transcript a={a} />}
      </section>
      <Inspector a={a} />
    </>
  )
}

function AgentTerminal({ a }: { a: Agent }) {
  const [argv, setArgv] = useState<{ argv: string[]; cwd: string } | null>(null)
  const [why, setWhy] = useState('')
  const [n, setN] = useState(0)
  useEffect(() => {
    setArgv(null)
    setWhy('')
    void call<{ argv: string[]; cwd: string }>('GET', `/v1/agents/${enc(a.id)}/terminal`).then(r => {
      if (r.status === 200) setArgv(r.body)
      else setWhy(messageOf(r).message)
    })
  }, [a.id, a.isStopped, n])
  if (why)
    return (
      <div class="term" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: 10 }}>
        <span class="sub">{why}</span>
        {a.isStopped && (
          <button type="button" class="b b-accent" onClick={() => void act('POST', `/v1/agents/${enc(a.id)}/restart`).then(() => setN(x => x + 1))}>
            Restart
          </button>
        )}
      </div>
    )
  if (!argv) return <div class="term" />
  return <Term argv={argv.argv} cwd={argv.cwd} />
}

type Turn = { role: 'user' | 'assistant' | 'tool'; at: number; text: string }

function Transcript({ a }: { a: Agent }) {
  const [turns, setTurns] = useState<Turn[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [why, setWhy] = useState('')
  const box = useRef<HTMLDivElement>(null)
  // Follows the newest turn, as a terminal does, unless the reader has
  // scrolled up to read.
  const follows = useRef(true)
  const load = async (from: string | null, replace: boolean) => {
    const r = await call<{ turns: Turn[]; nextCursor: string | null }>('GET', `/v1/agents/${enc(a.id)}/transcript?limit=60${from ? `&cursor=${enc(from)}` : ''}`)
    if (r.status !== 200) return setWhy(messageOf(r).message)
    setWhy('')
    setTurns(t => (replace ? r.body.turns : [...t, ...r.body.turns]))
    setCursor(r.body.nextCursor)
  }
  // Newest first from the API; drawn oldest at the top, like the terminal.
  // Read again when the agent moves on: a new state, or a new tool at work.
  useEffect(() => {
    follows.current = true
  }, [a.id])
  useEffect(() => {
    void load(null, true)
  }, [a.id, a.stateSince, a.since, a.cmd])
  useLayoutEffect(() => {
    const el = box.current
    if (el && follows.current) el.scrollTop = el.scrollHeight
  }, [turns])
  const shown = [...turns].reverse()
  return (
    <div
      ref={box}
      onScroll={e => {
        const el = e.currentTarget as HTMLDivElement
        follows.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
      }}
      class="term stack"
      data-testid="transcript"
      style={{ overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 6, font: '12.5px/19px var(--font-mono)', whiteSpace: 'pre-wrap', padding: '14px 16px' }}>
      {cursor && (
        <button type="button" class="b b-line" style={{ alignSelf: 'center' }} onClick={() => void load(cursor, false)}>
          Load older
        </button>
      )}
      {why && <span class="sub">{why}</span>}
      {!why && !turns.length && <span class="sub">Nothing said yet.</span>}
      {shown.map((t, i) => (
        <span key={i} style={{ color: t.role === 'user' ? 'var(--subtext0)' : 'var(--text)' }}>
          {t.role === 'user' ? '> ' : <span style={{ color: t.role === 'tool' ? 'var(--blue)' : 'var(--patina)' }}>● </span>}
          {t.text}
        </span>
      ))}
    </div>
  )
}

type TicketView = { tickets: { key: string; title: string; agents: { work: string | null; review: string | null; test: string | null } }[] }

function Inspector({ a }: { a: Agent }) {
  const tickets = useApi<TicketView>('/v1/tickets')
  const ctx = Math.round(a.ctx ?? 0)
  const ticket = tickets.data?.tickets.find(t => Object.values(t.agents).includes(a.id))
  const role = ticket ? (Object.entries(ticket.agents).find(([, id]) => id === a.id)?.[0] ?? '') : ''
  const ROLE: Record<string, string> = { work: 'worker', review: 'reviewer', test: 'tester' }
  return (
    <aside class="stack" aria-label="Inspector" style={{ width: 290, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 16, padding: 16, borderLeft: '1px solid #1d2120', overflow: 'auto' }}>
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
        <dd style={{ margin: 0 }}>{a.jobId ? 'in the background' : a.pane ? `in tab ${a.pane.win}` : a.kind}</dd>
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
            {ticket.key} · {ROLE[role] ?? role}
          </button>
          <span class="sub" style={{ fontSize: 12 }}>
            {ticket.title}
          </span>
        </div>
      )}
    </aside>
  )
}
