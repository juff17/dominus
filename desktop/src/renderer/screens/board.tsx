import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { laneOrder } from '../../../../backend/agents/order.ts'
import { ownBranch } from '../../../../backend/agents/place.ts'
import { contextPct } from '../../../../backend/settings/context.ts'
import { modelName } from '../../../../backend/settings/models.ts'
import { type Agent, type Monitor, MonitorState, Screen, ago, go, openAgent, stopMonitor, useLive } from '../api.ts'
import { popAgent, popClicks } from '../windows.ts'
import { PopPageButton } from './popout.tsx'
import { RoleTag } from './roles.tsx'
import { TrustCard } from './trust.tsx'
import { STATE } from '../states.ts'
import { Empty, ICON, Icon, Ring, Search, Seg } from '../ui.tsx'

export const nameOf = (a: Agent): string => {
  const branch = ownBranch(a)
  return branch ? `${a.title} ⑂ ${branch}` : a.title
}
export function AgentWhere({ a, refsClass = '' }: { a: Agent; refsClass?: string }) {
  const refs = [...(a.prs ?? []).map(p => ({ icon: ICON.pr, text: p.ref })), ...(a.tickets ?? []).map(key => ({ icon: ICON.tickets, text: key }))]
  if (!a.role && !refs.length) return null
  return (
    <span class="sub agent-where">
      <RoleTag role={a.role} />
      {refs.map(r => (
        <span key={r.text} class={`agent-ref ${refsClass}`}>
          <Icon d={r.icon} size={11} width={2} />
          <span class="mono">{r.text}</span>
        </span>
      ))}
    </span>
  )
}
export function AgentName({ a }: { a: Agent }) {
  return (
    <span class="agent-name">
      <span class="ellipsis">{a.title}</span>
      <AgentWhere a={a} />
    </span>
  )
}
export const ctxPct = (a: Agent): number => contextPct(a.ctx ?? 0, a.model ?? '')
export const ageOf = (a: Agent): number => (a.state === Lane.Working ? a.stateSince : a.since)
export const whereOf = (a: Agent): string => a.where
const MON_KIND: Record<string, string> = { 'pr-babysit': 'PR', 'log-watcher': 'LOGS' }
export const monKind = (m: Monitor): string => MON_KIND[m.kind] ?? m.kind.toUpperCase().slice(0, 5)
const MON_STATE = { action: ['▲', 'needs action', 'var(--warn)'], watching: ['◉', 'watching', 'var(--watch)'], stale: ['◌', 'stale', 'var(--sub)'], ended: ['✓', 'ended', 'var(--sub)'] } as const

export const Lane = { Needs: 'needs', Working: 'working', Done: 'done', Idle: 'idle' } as const
export type Lane = (typeof Lane)[keyof typeof Lane]

export const BoardView = { Lanes: 'Lanes', List: 'List' } as const
export type BoardView = (typeof BoardView)[keyof typeof BoardView]
export function Board() {
  const { snapshot } = useLive()
  const [q, setQ] = useState('')
  const [view, setView] = useState<BoardView>('Lanes')
  const [hidden, setHidden] = useState<Set<Lane>>(new Set())
  const [hover, setHover] = useState<Hover | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(hoverTimer.current), [])
  const hoverOn = (id: string, el: HTMLElement) => {
    clearTimeout(hoverTimer.current)
    const show = () => {
      if (el.isConnected) setHover({ id, ...tipPlace(el.getBoundingClientRect()) })
    }
    if (hover) show()
    else hoverTimer.current = setTimeout(show, TIP_DELAY_MS)
  }
  const hoverOff = (id: string) => {
    clearTimeout(hoverTimer.current)
    setHover(h => (h?.id === id ? null : h))
  }
  const hoverProps = (id: string) => ({ onMouseEnter: (e: MouseEvent) => hoverOn(id, e.currentTarget as HTMLElement), onMouseLeave: () => hoverOff(id) })
  if (!snapshot) return <Empty>Connecting to dominusd…</Empty>
  const ql = q.toLowerCase()
  const match = (a: Agent) => !ql || [a.title, a.repo, a.branch ?? '', a.prompt, a.cwd].some(s => s.toLowerCase().includes(ql))
  const watchers = snapshot.agents.filter(a => a.isWatcher || a.monitors.length)
  const by = (l: Lane): Agent[] => snapshot.agents.filter(a => a.lane === l && match(a)).sort(laneOrder(l))
  const needs = by(Lane.Needs)
  const untrusted = (snapshot.untrusted ?? []).filter(r => !ql || [r.folder, ...r.starts.map(s => s.title)].some(s => s.toLowerCase().includes(ql)))
  const needCount = needs.length + untrusted.length
  const working = by(Lane.Working)
  const done = by(Lane.Done)
  const idle = by(Lane.Idle)
  const monitors = watchers.flatMap(a => a.monitors.filter(m => m.state !== MonitorState.Ended).map(m => ({ a, m })))
  const tipAgent = hover ? snapshot.agents.find(a => a.id === hover.id) : undefined
  const tipMon = hover && !tipAgent ? monitors.find(({ m }) => `mon:${m.key}` === hover.id) : undefined
  const toggle = (l: Lane) => setHidden(h => (h.has(l) ? new Set([...h].filter(x => x !== l)) : new Set([...h, l])))
  const chip = (l: Lane, n: number, label: string) => {
    const s = STATE[l]
    const on = !hidden.has(l)
    return (
      <button type="button" key={l} aria-pressed={on} onClick={() => toggle(l)} style={{ height: 26, padding: '0 10px', borderRadius: 'var(--radius-pill)', border: 0, background: on ? s.wash : 'transparent', color: s.color, font: '600 var(--text-sm) var(--font-ui)', opacity: on ? 1 : 0.5 }}>
        {s.glyph} {n} {label}
      </button>
    )
  }
  const tasks = snapshot.agents.filter(a => a.lane !== null).length
  return (
    <main class="main" aria-label="Board">
      <header class="head">
        <h1>Board</h1>
        <span class="sub">
          {tasks} tasks · {monitors.length} monitors
        </span>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {chip(Lane.Needs, needCount, 'need you')}
          {chip(Lane.Working, working.length, 'working')}
          {chip(Lane.Done, done.length, 'done')}
          {chip(Lane.Idle, idle.length, 'idle')}
        </div>
        <span class="grow" />
        <Search label="Filter agents" placeholder="Filter by repo, branch, prompt" value={q} onInput={setQ} width={240} />
        <Seg label="View" value={view} options={[BoardView.Lanes, BoardView.List] as const} onChange={setView} />
        <PopPageButton page="board" />
      </header>

      {view === BoardView.List && !hidden.has('needs') && untrusted.length > 0 && (
        <div class="trust-row">
          {untrusted.map(r => (
            <TrustCard key={r.id} r={r} />
          ))}
        </div>
      )}
      {view === BoardView.List ? (
        <AgentList agents={LANES.filter(l => !hidden.has(l)).flatMap(by)} empty={hidden.size === LANES.length ? ALL_HIDDEN : ql ? `No agent matches “${q}”.` : 'No agents.'} />
      ) : hidden.size === LANES.length ? (
        <Empty>{ALL_HIDDEN}</Empty>
      ) : ql && ![needs, untrusted, working, done, idle].some(l => l.length) ? (
        <Empty>No agent matches “{q}”.</Empty>
      ) : (
        <div class="lanes">
          {!hidden.has('needs') && (
            <section class="lane" aria-label="Needs you" style={{ gap: 10 }}>
              <h2 style={{ color: 'var(--warn)' }}>
                <span>▲ Needs you</span>
                <span class="pill" style={{ background: STATE.needs.wash }}>
                  {needCount}
                </span>
                <span class="grow" />
                <span class="sub" style={{ fontWeight: 400, fontSize: 'var(--text-sm)' }}>
                  oldest first
                </span>
              </h2>
              {needs.map(a => (
                <button type="button" key={a.id} class="link card" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ borderColor: 'var(--warn-line)', boxShadow: '0 6px 18px rgba(0,0,0,.25)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                    <span class="glyph-box" style={{ background: STATE.needs.wash, color: STATE.needs.color }}>
                      ▲
                    </span>
                    <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
                      <span class="ellipsis" style={{ fontWeight: 600 }}>
                        <AgentName a={a} />
                      </span>
                      <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
                        {a.need ?? 'input'} · {ago(ageOf(a))}
                      </span>
                    </span>
                  </div>
                  <div class="quote" style={{ color: 'var(--warn)' }}>
                    {a.cmd || a.prompt}
                  </div>
                </button>
              ))}
              {untrusted.map(r => (
                <TrustCard key={r.id} r={r} />
              ))}
              {!needCount && <Empty>Nothing needs you.</Empty>}
            </section>
          )}

          {!hidden.has('working') && (
            <section class="lane" aria-label="Working">
              <h2 style={{ color: 'var(--info)' }}>
                <span>✻ Working</span>
                <span class="pill" style={{ background: STATE.working.wash }}>
                  {working.length}
                </span>
              </h2>
              {working.map(a => {
                const sel = hover?.id === a.id
                return (
                  <button type="button" key={a.id} class="link card" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ gap: 5, padding: '9px 11px', background: sel ? 'var(--selected)' : undefined, borderColor: sel ? 'var(--accent)' : undefined }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span class="ellipsis grow" style={{ fontWeight: 600 }}>
                        <AgentName a={a} />
                      </span>
                      <span class="mono sub" style={{ fontSize: 'var(--text-xs)' }}>
                        {ago(ageOf(a))}
                      </span>
                      <Ring pct={ctxPct(a)} />
                    </span>
                    <span class="mono ellipsis" style={{ fontSize: 'var(--text-sm)', color: 'var(--info)' }}>
                      {a.cmd || 'Thinking…'}
                    </span>
                  </button>
                )
              })}
              {!working.length && <Empty>Nothing running.</Empty>}
            </section>
          )}

          {!hidden.has('done') && (
            <section class="lane" aria-label="Done">
              <h2 style={{ color: 'var(--ok)' }}>
                <span>✓ Done</span>
                <span class="pill" style={{ background: 'var(--ok-fill)' }}>
                  {done.length}
                </span>
              </h2>
              {done.slice(0, 4).map(a => (
                <button type="button" key={a.id} class="link card" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ gap: 5 }}>
                  <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span class="ellipsis" style={{ fontWeight: 600 }}>
                      <AgentName a={a} />
                    </span>
                    <span class="sub" style={{ fontSize: 'var(--text-sm)', whiteSpace: 'nowrap' }}>
                      {ago(ageOf(a))} ago
                    </span>
                  </span>
                  <span class="ellipsis">{a.cmd || a.prompt.split('\n')[0]}</span>
                  {a.toReview ? (
                    <span class="sub" style={{ fontSize: 'var(--text-sm)' }} data-testid="to-review">
                      {a.toReview} {a.toReview === 1 ? 'file' : 'files'} to review
                    </span>
                  ) : null}
                </button>
              ))}
              {done.length > 4 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingTop: 6, borderTop: '1px dashed var(--raised)' }}>
                  <span class="sub" style={{ fontSize: 'var(--text-sm)', padding: '2px 4px' }}>
                    {done.length - 4} older
                  </span>
                  {done.slice(4).map(a => (
                    <button type="button" key={a.id} class="link row sub" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ display: 'flex', gap: 8, padding: 4, borderRadius: 'var(--radius-sm)' }}>
                      <span style={{ color: 'var(--ok)' }}>✓</span>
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
              <h2 style={{ color: 'var(--sub)' }}>
                <span>○ Idle</span>
                <span class="pill">{idle.length}</span>
              </h2>
              {idle.map(a => {
                const s = a.isStopped ? STATE.stopped : STATE.idle
                return (
                  <button type="button" key={a.id} class="link row" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '7px 8px', borderRadius: 'var(--radius-md)', color: a.isStopped ? 'var(--muted)' : 'var(--fg)' }}>
                    <span style={{ display: 'flex', gap: 6 }}>
                      <span style={{ fontWeight: 600 }}>{s.glyph}</span>
                      <span class="ellipsis grow" style={{ fontWeight: 600 }}>
                        <AgentName a={a} />
                      </span>
                      <span style={{ fontSize: 'var(--text-sm)', whiteSpace: 'nowrap' }}>{ago(ageOf(a))}</span>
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
        <h2 style={{ margin: '0 0 4px', display: 'flex', alignItems: 'center', gap: 8, fontSize: 'var(--text-md)', color: 'var(--watch)' }}>
          <span>◉ Monitors</span>
          <span class="pill" style={{ background: STATE.watching.wash }}>
            {monitors.length}
          </span>
          <span class="grow" />
          <button type="button" class="link" onClick={() => go({ screen: Screen.Monitors })} style={{ fontWeight: 500, fontSize: 'var(--text-sm)', color: 'var(--accent)' }}>
            Open Monitors →
          </button>
        </h2>
        <div class="strip-rows">
          {monitors.map(({ a, m }) => {
            const [glyph, state, color] = MON_STATE[m.state]
            return (
              <div key={m.key} class="row mon-row" data-monitor={m.key} {...hoverProps(`mon:${m.key}`)} style={{ background: m.state === MonitorState.Action ? 'var(--warn-wash)' : 'transparent' }}>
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
                <span class="sub" style={{ fontSize: 'var(--text-sm)', textAlign: 'right' }}>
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
        </div>
      </section>
      {hover && (tipAgent || tipMon) && (
        <div role="tooltip" class="tip" style={{ position: 'fixed', left: hover.x, top: hover.y, width: hover.width, transform: hover.isAbove ? 'translateY(-100%)' : undefined }}>
          {tipAgent ? <AgentTip a={tipAgent} /> : tipMon && <MonitorTip a={tipMon.a} m={tipMon.m} />}
        </div>
      )}
    </main>
  )
}

type Hover = { id: string; x: number; y: number; width: number; isAbove: boolean }
const TIP_DELAY_MS = 250
const TIP_WIDTH = { least: 290, most: 340 }
const TIP_ROOM = 230
const TIP_EDGE = 8
const CTX_HIGH = 80

function tipPlace(r: DOMRect): Omit<Hover, 'id'> {
  const width = Math.min(TIP_WIDTH.most, Math.max(TIP_WIDTH.least, r.width))
  const isAbove = r.bottom + TIP_ROOM > innerHeight
  return { x: Math.max(TIP_EDGE, Math.min(r.left, innerWidth - width - TIP_EDGE)), y: isAbove ? r.top - 6 : r.bottom + 6, width, isAbove }
}

function TipSaid({ who, color, children }: { who: string; color?: string; children: ComponentChildren }) {
  return (
    <div class={`tip-said ${color ? '' : 'tip-you'}`} data-tip={who.toLowerCase()}>
      <b style={{ color }}>{who}</b>
      <div class="tip-body">{children}</div>
    </div>
  )
}

function AgentTip({ a }: { a: Agent }) {
  const asked = a.last?.who === 'you' ? a.last.text : a.prompt
  const said = a.recap || (a.last?.who === 'agent' ? a.last.text : '')
  const branch = a.worktree ? ownBranch(a) || a.worktree : a.branch
  const pct = Math.round(ctxPct(a))
  const isHigh = pct >= CTX_HIGH
  const color = a.isStopped ? STATE.stopped.color : STATE[a.lane ?? a.state].color
  return (
    <>
      {asked && (
        <TipSaid who="You">
          <span class="tip-text">{asked}</span>
        </TipSaid>
      )}
      {(said || a.toReview || !asked) && (
        <TipSaid who={a.recap ? 'Recap' : 'Agent'} color={color}>
          {(said || !asked) && <span class="tip-text">{said || a.cmd}</span>}
          {a.toReview ? (
            <span class="tip-review">
              {a.toReview} {a.toReview === 1 ? 'file' : 'files'} to review
            </span>
          ) : null}
        </TipSaid>
      )}
      <div class="tip-foot">
        <span class="mono ellipsis">{branch}</span>
        <span class="tip-ctx">
          {a.model && `${modelName(a.model)} · `}
          <span style={{ color: isHigh ? 'var(--warn)' : undefined }}>{pct}%</span>
        </span>
      </div>
      <div class="tip-bar" role="img" aria-label={`Context ${pct}% used`}>
        <div style={{ width: `${pct}%`, background: isHigh ? 'var(--warn)' : 'var(--info)' }} />
      </div>
    </>
  )
}

function MonitorTip({ a, m }: { a: Agent; m: Monitor }) {
  const [, , color] = MON_STATE[m.state]
  return (
    <>
      <TipSaid who={monKind(m)} color={color}>
        <span class="tip-text">{m.description}</span>
        {m.event?.line && <span class="tip-text sub">{m.event.line}</span>}
      </TipSaid>
      <div class="tip-foot">
        <span class="ellipsis">{[a.title, a.repo].filter(Boolean).join(' · ')}</span>
        <span class="tip-ctx">started {ago(m.startedAt)} ago</span>
      </div>
    </>
  )
}

const LANES: Lane[] = [Lane.Needs, Lane.Working, Lane.Done, Lane.Idle]
const ALL_HIDDEN = 'Every lane is hidden. Click a count above to show its lane.'

function AgentList({ agents, empty }: { agents: Agent[]; empty: string }) {
  return (
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', borderRadius: 'var(--radius-lg)', background: 'var(--panel)' }}>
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
                {...popClicks(() => popAgent(a), () => void openAgent(a))}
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
                <td class="mono ellipsis" style={{ maxWidth: 0, width: '100%', fontSize: 'var(--text-sm)' }}>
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
