// Board: every agent in four lanes by state, and the monitors under them.
// A card only opens its agent; answering happens in the session.

import { useState } from 'preact/hooks'
import { ownBranch } from '../../../../ghostty/agents/place.ts'
import { contextPct } from '../../../../ghostty/settings/context.ts'
import { type Agent, type Monitor, ago, go, openAgent, stopMonitor, useLive } from '../api.ts'
import { Empty, Ring, STATE, Search, Seg } from '../ui.tsx'

// The agent in words, for a sentence or a search.
export const nameOf = (a: Agent): string => {
  const branch = ownBranch(a)
  return branch ? `${a.title} ⑂ ${branch}` : a.title
}
// The agent in a row or card: its title, and under it, smaller and dimmed,
// the worktree it works in, with its branch when that is its own
// (ownBranch). The session's header names the branch whatever it is.
export function AgentName({ a }: { a: Agent }) {
  const branch = ownBranch(a)
  return (
    <span class="agent-name">
      <span class="ellipsis">{a.title}</span>
      {a.worktree && (
        <span class="ellipsis sub agent-worktree" title={a.branch ? `⑂ ${a.branch}` : undefined}>
          ⑂ {a.worktree}
          {branch && ` · ${branch}`}
        </span>
      )}
    </span>
  )
}
// ctx is the tokens the agent's last turn read; this is its share of the
// model's window.
export const ctxPct = (a: Agent): number => contextPct(a.ctx ?? 0, a.model ?? '')
// How long a card has been as it is, as the TUI's cards count it
// (hub/view.ts): a working agent since its state began, any other since
// what it shows now began (the prompt it waits on, the reply it gave).
export const ageOf = (a: Agent): number => (a.state === 'working' ? a.stateSince : a.since)
// dominusd's words, the TUI's card's.
export const whereOf = (a: Agent): string => a.where
const MON_KIND: Record<string, string> = { 'pr-babysit': 'PR', 'pipeline-watch': 'PIPE', 'log-watcher': 'LOGS' }
export const monKind = (m: Monitor): string => MON_KIND[m.kind] ?? m.kind.toUpperCase().slice(0, 5)
const MON_STATE = { action: ['▲', 'needs action', 'var(--peach)'], watching: ['◉', 'watching', 'var(--rose)'], stale: ['◌', 'stale', 'var(--subtext0)'], ended: ['✓', 'ended', 'var(--subtext0)'] } as const

type Lane = 'needs' | 'working' | 'done' | 'idle'

export function Board() {
  const { snapshot } = useLive()
  const [q, setQ] = useState('')
  const [view, setView] = useState<'Lanes' | 'List'>('Lanes')
  const [hidden, setHidden] = useState<Set<Lane>>(new Set())
  // The tooltip sits on the page, not in the lane, which would clip it: below
  // the card, or above it near the window's foot, and always inside the window.
  const [hover, setHover] = useState<{ a: Agent; x: number; y: number; isAbove: boolean } | null>(null)
  const hoverOn = (a: Agent, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const isAbove = r.bottom + 200 > innerHeight
    setHover({ a, x: Math.max(8, Math.min(r.left + r.width * 0.4, innerWidth - 316)), y: isAbove ? r.top - 6 : r.bottom + 6, isAbove })
  }
  if (!snapshot) return <Empty>Connecting to dominusd…</Empty>
  const ql = q.toLowerCase()
  const match = (a: Agent) => !ql || [a.title, a.repo, a.branch ?? '', a.prompt, a.cwd].some(s => s.toLowerCase().includes(ql))
  const watchers = snapshot.agents.filter(a => a.isWatcher || a.monitors.length)
  // The lanes dominusd gives (Agent.lane), as the TUI and its counts have
  // them: a watcher only in Needs you, there whatever it asks. Ordered as
  // the TUI orders them (agents/board.ts): what waits longest first in
  // Needs you and Idle, newest first in Working and Done. A card a monitor
  // raised is drawn as that monitor's.
  const oldestFirst = (l: Lane) => l === 'needs' || l === 'idle'
  const by = (l: Lane): Agent[] => snapshot.agents.filter(a => a.lane === l && match(a)).sort((x, y) => (oldestFirst(l) ? x.since - y.since : y.since - x.since))
  const raised = (a: Agent) => a.need === 'monitor' && a.monitors.some(m => m.state === 'action')
  const needs = by('needs').filter(a => !raised(a))
  const acting = by('needs').filter(raised)
  const working = by('working')
  // As the snapshot has it now, not as it was when the pointer came in.
  const tip = hover ? working.find(a => a.id === hover.a.id) : undefined
  const done = by('done')
  const idle = by('idle')
  const monitors = watchers.flatMap(a => a.monitors.filter(m => m.state !== 'ended').map(m => ({ a, m })))
  const toggle = (l: Lane) => setHidden(h => (h.has(l) ? new Set([...h].filter(x => x !== l)) : new Set([...h, l])))
  const chip = (l: Lane, n: number, label: string) => {
    const s = STATE[l]
    const on = !hidden.has(l)
    return (
      <button type="button" key={l} aria-pressed={on} onClick={() => toggle(l)} style={{ height: 26, padding: '0 10px', borderRadius: 999, border: 0, background: on ? s.wash : 'transparent', color: s.color, font: '600 12px var(--font-ui)', opacity: on ? 1 : 0.5 }}>
        {s.glyph} {n} {label}
      </button>
    )
  }
  // Every card in a lane, as the TUI counts them: a watcher that needs you too.
  const tasks = snapshot.agents.filter(a => a.lane !== null).length
  return (
    <main class="main" aria-label="Board">
      <header class="head">
        <h1>Board</h1>
        <span class="sub">
          {tasks} tasks · {monitors.length} monitors
        </span>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {chip('needs', needs.length + acting.length, 'need you')}
          {chip('working', working.length, 'working')}
          {chip('done', done.length, 'done')}
          {chip('idle', idle.length, 'idle')}
        </div>
        <span class="grow" />
        <Search label="Filter agents" placeholder="Filter by repo, branch, prompt" value={q} onInput={setQ} width={240} />
        <Seg label="View" value={view} options={['Lanes', 'List'] as const} onChange={setView} />
      </header>

      {view === 'List' ? (
        // Lane by lane, as the lanes show them: needs you first.
        <AgentList agents={LANES.filter(l => !hidden.has(l)).flatMap(by)} empty={hidden.size === LANES.length ? ALL_HIDDEN : ql ? `No agent matches “${q}”.` : 'No agents.'} />
      ) : hidden.size === LANES.length ? (
        <Empty>{ALL_HIDDEN}</Empty>
      ) : ql && ![needs, acting, working, done, idle].some(l => l.length) ? (
        <Empty>No agent matches “{q}”.</Empty>
      ) : (
        <div class="lanes">
          {!hidden.has('needs') && (
            <section class="lane" aria-label="Needs you" style={{ gap: 10 }}>
              <h2 style={{ color: 'var(--peach)' }}>
                <span>▲ Needs you</span>
                <span class="pill" style={{ background: STATE.needs.wash }}>
                  {needs.length + acting.length}
                </span>
                <span class="grow" />
                <span class="sub" style={{ fontWeight: 400, fontSize: 12 }}>
                  oldest first
                </span>
              </h2>
              {needs.map(a => (
                <button type="button" key={a.id} class="link card" data-agent={a.id} onClick={() => openAgent(a)} style={{ borderColor: 'rgba(255, 160, 77, 0.45)', boxShadow: '0 6px 18px rgba(0,0,0,.25)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                    <span class="glyph-box" style={{ background: STATE.needs.wash, color: STATE.needs.color }}>
                      ▲
                    </span>
                    <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
                      <span class="ellipsis" style={{ fontWeight: 600 }}>
                        <AgentName a={a} />
                      </span>
                      <span class="sub" style={{ fontSize: 11.5 }}>
                        {a.need ?? 'input'} · {ago(ageOf(a))}
                      </span>
                    </span>
                  </div>
                  <div class="quote" style={{ color: 'var(--peach)' }}>
                    {a.cmd || a.prompt}
                  </div>
                </button>
              ))}
              {acting.map(w => {
                const m = w.monitors.find(x => x.state === 'action') as Monitor
                return (
                  <button type="button" key={w.id} class="link card" data-agent={w.id} onClick={() => openAgent(w)} style={{ border: '1px dashed rgba(217, 139, 196, 0.6)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <span class="glyph-box" style={{ background: STATE.watching.wash, color: STATE.watching.color }}>
                        ◉
                      </span>
                      <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
                        <span class="ellipsis" style={{ fontWeight: 600 }}>
                          {m.description}
                        </span>
                        <span class="sub" style={{ fontSize: 11.5 }}>
                          monitor · {monKind(m).toLowerCase()} · {ago(m.event?.at ?? m.startedAt)}
                        </span>
                      </span>
                    </div>
                    <div class="quote" style={{ color: 'var(--rose)' }}>
                      {m.event?.line ?? 'waiting for you'}
                    </div>
                  </button>
                )
              })}
              {!needs.length && !acting.length && <Empty>Nothing needs you.</Empty>}
            </section>
          )}

          {!hidden.has('working') && (
            <section class="lane" aria-label="Working" onMouseLeave={() => setHover(null)}>
              <h2 style={{ color: 'var(--blue)' }}>
                <span>✻ Working</span>
                <span class="pill" style={{ background: STATE.working.wash }}>
                  {working.length}
                </span>
              </h2>
              {working.map(a => {
                const sel = hover?.a.id === a.id
                return (
                  <button type="button" key={a.id} class="link card" data-agent={a.id} onClick={() => openAgent(a)} onMouseEnter={e => hoverOn(a, e.currentTarget as HTMLElement)} style={{ gap: 5, padding: '9px 11px', background: sel ? '#1f2625' : undefined, borderColor: sel ? 'var(--patina)' : undefined }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span class="ellipsis grow" style={{ fontWeight: 600 }}>
                        <AgentName a={a} />
                      </span>
                      <span class="mono sub" style={{ fontSize: 11 }}>
                        {ago(ageOf(a))}
                      </span>
                      <Ring pct={ctxPct(a)} />
                    </span>
                    <span class="mono ellipsis" style={{ fontSize: 11.5, color: 'var(--blue)' }}>
                      {a.cmd || 'Thinking…'}
                    </span>
                  </button>
                )
              })}
              {!working.length && <Empty>Nothing running.</Empty>}
              {hover && tip && (
                <div role="tooltip" class="tip" style={{ position: 'fixed', left: hover.x, top: hover.y, transform: hover.isAbove ? 'translateY(-100%)' : undefined }}>
                  <span class="sub" style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
                    {tip.title.toUpperCase()} · TASK
                  </span>
                  <span>{tip.prompt || tip.cmd}</span>
                  <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {tip.branch && <span class="chip" style={{ background: 'var(--base)', color: 'var(--text)' }}>⑂ {tip.branch}</span>}
                    {tip.model && <span class="chip" style={{ background: 'var(--base)', color: 'var(--text)' }}>{tip.model}</span>}
                    <span class="chip" style={{ background: 'var(--base)', color: 'var(--text)' }}>
                      ctx {Math.round(ctxPct(tip))}%
                    </span>
                  </span>
                </div>
              )}
            </section>
          )}

          {!hidden.has('done') && (
            <section class="lane" aria-label="Done">
              <h2 style={{ color: 'var(--green)' }}>
                <span>✓ Done</span>
                <span class="pill" style={{ background: 'rgba(166, 227, 95, 0.14)' }}>
                  {done.length}
                </span>
              </h2>
              {done.slice(0, 4).map(a => (
                <button type="button" key={a.id} class="link card" data-agent={a.id} onClick={() => openAgent(a)} style={{ gap: 5 }}>
                  <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span class="ellipsis" style={{ fontWeight: 600 }}>
                      <AgentName a={a} />
                    </span>
                    <span class="sub" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                      {ago(ageOf(a))} ago
                    </span>
                  </span>
                  <span class="ellipsis">{a.cmd || a.prompt.split('\n')[0]}</span>
                  {a.toReview ? (
                    <span class="sub" style={{ fontSize: 11.5 }} data-testid="to-review">
                      {a.toReview} {a.toReview === 1 ? 'file' : 'files'} to review
                    </span>
                  ) : null}
                </button>
              ))}
              {done.length > 4 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 6, borderTop: '1px dashed var(--surface0)' }}>
                  <span class="sub" style={{ fontSize: 12, padding: '2px 4px' }}>
                    {done.length - 4} older
                  </span>
                  {done.slice(4).map(a => (
                    <button type="button" key={a.id} class="link row sub" data-agent={a.id} onClick={() => openAgent(a)} style={{ display: 'flex', gap: 8, padding: 4, borderRadius: 6 }}>
                      <span style={{ color: 'var(--green)' }}>✓</span>
                      <span class="ellipsis">
                        {a.title} · {a.toReview ? `${a.toReview} to review · ` : ''}
                        {a.cmd || a.prompt.split('\n')[0]}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {!done.length && <Empty>Nothing finished yet.</Empty>}
            </section>
          )}

          {!hidden.has('idle') && (
            <section class="lane" aria-label="Idle" style={{ gap: 6 }}>
              <h2 style={{ color: 'var(--subtext0)' }}>
                <span>○ Idle</span>
                <span class="pill">{idle.length}</span>
              </h2>
              {idle.map(a => {
                const s = a.isStopped ? STATE.stopped : STATE.idle
                return (
                  <button type="button" key={a.id} class="link row" data-agent={a.id} onClick={() => openAgent(a)} style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '7px 8px', borderRadius: 8, color: a.isStopped ? 'var(--overlay1)' : 'var(--text)' }}>
                    <span style={{ display: 'flex', gap: 6 }}>
                      {/* The glyph sits beside the name, not in its span: there
                          it pushed the name past the room it was cut to, and
                          the span cut the whole name to a bare "…". */}
                      <span style={{ fontWeight: 600 }}>{s.glyph}</span>
                      <span class="ellipsis grow" style={{ fontWeight: 600 }}>
                        <AgentName a={a} />
                      </span>
                      <span style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>{ago(ageOf(a))}</span>
                    </span>
                  </button>
                )
              })}
              {!idle.length && <Empty>No idle agents.</Empty>}
            </section>
          )}
        </div>
      )}

      <section class="strip" aria-label="Monitors">
        <h2 style={{ margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--rose)' }}>
          <span>◉ Monitors</span>
          <span class="pill" style={{ background: STATE.watching.wash }}>
            {monitors.length}
          </span>
          <span class="grow" />
          <button type="button" class="link" onClick={() => go({ screen: 'monitors' })} style={{ fontWeight: 500, fontSize: 12, color: 'var(--patina)' }}>
            Open Monitors →
          </button>
        </h2>
        {monitors.map(({ a, m }) => {
          const [glyph, state, color] = MON_STATE[m.state]
          return (
            <div key={m.key} class="row mon-row" data-monitor={m.key} style={{ background: m.state === 'action' ? 'rgba(255, 160, 77, 0.08)' : 'transparent' }}>
              <span style={{ color, fontWeight: 600 }}>
                {glyph} {state}
              </span>
              <span class="kind" style={{ justifySelf: 'start' }}>
                {monKind(m)}
              </span>
              <span class="ellipsis">
                <b>{m.description}</b> <span class="sub">{a.repo}</span>
              </span>
              <span class="ellipsis sub">{m.event?.line ?? ''}</span>
              <span class="sub" style={{ fontSize: 11.5, textAlign: 'right' }}>
                {m.event ? `${ago(m.event.at)} ago` : ''}
              </span>
              <span style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                <button type="button" class="b b-line" style={{ height: 24 }} onClick={() => openAgent(a)}>
                  Open
                </button>
                <button type="button" class="b b-line" style={{ height: 24 }} aria-label="Stop monitor" onClick={() => void stopMonitor(m, nameOf(a))}>
                  Stop
                </button>
              </span>
            </div>
          )
        })}
        {!monitors.length && <span class="sub" style={{ padding: '4px 8px' }}>No monitors running.</span>}
      </section>
    </main>
  )
}

const LANES: Lane[] = ['needs', 'working', 'done', 'idle']
const ALL_HIDDEN = 'Every lane is hidden. Click a count above to show its lane.'

function AgentList({ agents, empty }: { agents: Agent[]; empty: string }) {
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', borderRadius: 12, background: 'var(--mantle)' }}>
      <table class="grid" aria-label="Agents">
        <thead>
          <tr>
            <th>State</th>
            <th>Agent</th>
            <th>Doing</th>
            <th>Since</th>
            <th>Context</th>
          </tr>
        </thead>
        <tbody>
          {agents.map(a => {
            const s = a.isStopped ? STATE.stopped : STATE[a.state]
            return (
              <tr
                key={a.id}
                data-agent={a.id}
                tabIndex={0}
                onClick={() => openAgent(a)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    openAgent(a)
                  }
                }}
                style={{ cursor: 'pointer' }}
              >
                <td style={{ color: s.color, fontWeight: 600 }}>
                  {s.glyph} {s.name}
                </td>
                <td style={{ fontWeight: 600 }}>
                  <AgentName a={a} />
                </td>
                {/* Takes the room the other columns leave and cuts its text to
                    fit, so Since and Context stay on screen in a small window. */}
                <td class="mono ellipsis" style={{ maxWidth: 0, width: '100%', fontSize: 12 }}>
                  {a.cmd || a.prompt.split('\n')[0]}
                </td>
                <td class="sub">{ago(ageOf(a))}</td>
                <td>
                  <Ring pct={ctxPct(a)} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {!agents.length && <Empty>{empty}</Empty>}
    </div>
  )
}
