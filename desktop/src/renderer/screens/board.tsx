import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { laneOrder } from '../../../../backend/agents/order.ts'
import { ownBranch } from '../../../../backend/agents/place.ts'
import { refWord } from '../../../../backend/core/pr-label.ts'
import { contextPct } from '../../../../backend/settings/context.ts'
import { type Agent, type Monitor, MonitorState, Screen, ago, go, openAgent, stopMonitor, useLive } from '../api.ts'
import { popAgent, popClicks } from '../windows.ts'
import { PopPageButton } from './popout.tsx'
import { RoleTag } from './roles.tsx'
import { TrustCard } from './trust.tsx'
import { Empty, ICON, Icon, Ring, STATE, Search, Seg } from '../ui.tsx'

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
const MON_STATE = { action: ['▲', 'needs action', 'var(--peach)'], watching: ['◉', 'watching', 'var(--rose)'], stale: ['◌', 'stale', 'var(--subtext0)'], ended: ['✓', 'ended', 'var(--subtext0)'] } as const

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
  const hoverOn = (id: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const isAbove = r.bottom + 200 > innerHeight
    setHover({ id, x: Math.max(8, Math.min(r.left + r.width * 0.4, innerWidth - 316)), y: isAbove ? r.top - 6 : r.bottom + 6, isAbove })
  }
  const hoverProps = (id: string) => ({ onMouseEnter: (e: MouseEvent) => hoverOn(id, e.currentTarget as HTMLElement), onMouseLeave: () => setHover(h => (h?.id === id ? null : h)) })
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
      <button type="button" key={l} aria-pressed={on} onClick={() => toggle(l)} style={{ height: 26, padding: '0 10px', borderRadius: 999, border: 0, background: on ? s.wash : 'transparent', color: s.color, font: '600 12px var(--font-ui)', opacity: on ? 1 : 0.5 }}>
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
              <h2 style={{ color: 'var(--peach)' }}>
                <span>▲ Needs you</span>
                <span class="pill" style={{ background: STATE.needs.wash }}>
                  {needCount}
                </span>
                <span class="grow" />
                <span class="sub" style={{ fontWeight: 400, fontSize: 12 }}>
                  oldest first
                </span>
              </h2>
              {needs.map(a => (
                <button type="button" key={a.id} class="link card" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ borderColor: 'rgba(255, 160, 77, 0.45)', boxShadow: '0 6px 18px rgba(0,0,0,.25)' }}>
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
              {untrusted.map(r => (
                <TrustCard key={r.id} r={r} />
              ))}
              {!needCount && <Empty>Nothing needs you.</Empty>}
            </section>
          )}

          {!hidden.has('working') && (
            <section class="lane" aria-label="Working">
              <h2 style={{ color: 'var(--blue)' }}>
                <span>✻ Working</span>
                <span class="pill" style={{ background: STATE.working.wash }}>
                  {working.length}
                </span>
              </h2>
              {working.map(a => {
                const sel = hover?.id === a.id
                return (
                  <button type="button" key={a.id} class="link card" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ gap: 5, padding: '9px 11px', background: sel ? '#1f2625' : undefined, borderColor: sel ? 'var(--patina)' : undefined }}>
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
                <button type="button" key={a.id} class="link card" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ gap: 5 }}>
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
                    <button type="button" key={a.id} class="link row sub" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ display: 'flex', gap: 8, padding: 4, borderRadius: 6 }}>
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
                  <button type="button" key={a.id} class="link row" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)} style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '7px 8px', borderRadius: 8, color: a.isStopped ? 'var(--overlay1)' : 'var(--text)' }}>
                    <span style={{ display: 'flex', gap: 6 }}>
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
          <button type="button" class="link" onClick={() => go({ screen: Screen.Monitors })} style={{ fontWeight: 500, fontSize: 12, color: 'var(--patina)' }}>
            Open Monitors →
          </button>
        </h2>
        <div class="strip-rows">
          {monitors.map(({ a, m }) => {
            const [glyph, state, color] = MON_STATE[m.state]
            return (
              <div key={m.key} class="row mon-row" data-monitor={m.key} {...hoverProps(`mon:${m.key}`)} style={{ background: m.state === MonitorState.Action ? 'rgba(255, 160, 77, 0.08)' : 'transparent' }}>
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
        </div>
      </section>
      {hover && (tipAgent || tipMon) && (
        <div role="tooltip" class="tip" style={{ position: 'fixed', left: hover.x, top: hover.y, transform: hover.isAbove ? 'translateY(-100%)' : undefined }}>
          {tipAgent ? <AgentTip a={tipAgent} /> : tipMon && <MonitorTip a={tipMon.a} m={tipMon.m} />}
        </div>
      )}
    </main>
  )
}

type Hover = { id: string; x: number; y: number; isAbove: boolean }
const TIP_HEAD = { needs: 'NEEDS YOU', working: 'TASK', done: 'DONE', idle: 'IDLE' } as const

function TipChip({ icon, children }: { icon?: string; children: ComponentChildren }) {
  return (
    <span class="chip" style={{ background: 'var(--base)', color: 'var(--text)' }}>
      {icon && <Icon d={icon} size={11} width={2} />}
      <span class="ellipsis">{children}</span>
    </span>
  )
}

function TipHead({ children }: { children: ComponentChildren }) {
  return (
    <span class="sub" style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
      {children}
    </span>
  )
}

function AgentTip({ a }: { a: Agent }) {
  const head = a.isStopped ? 'STOPPED' : TIP_HEAD[a.lane ?? a.state]
  const branch = a.worktree ? ownBranch(a) : a.branch
  return (
    <>
      <TipHead>
        {a.title.toUpperCase()} · {head}
      </TipHead>
      {a.recap && (
        <span class="tip-text" data-tip="recap">
          <TipLabel>Recap</TipLabel>
          {a.recap}
        </span>
      )}
      {a.last ? (
        <span class="tip-text" data-tip="last" style={{ WebkitLineClamp: a.recap ? 3 : 4 }}>
          <TipLabel>{a.last.who === 'you' ? 'You' : 'Agent'}</TipLabel>
          {a.last.text}
        </span>
      ) : (
        <span class="tip-text">{a.prompt || a.cmd}</span>
      )}
      {a.lane === 'needs' && a.cmd && a.prompt && <span class="tip-text mono" style={{ fontSize: 11.5, color: 'var(--peach)' }}>{a.cmd}</span>}
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {a.worktree && <TipChip icon={ICON.folder}>{a.worktree}</TipChip>}
        {branch && <TipChip>⑂ {branch}</TipChip>}
        {(a.prs ?? []).map(p => (
          <TipChip key={p.url} icon={ICON.pr}>
            {refWord(p.ref)} {p.ref}
          </TipChip>
        ))}
        {(a.tickets ?? []).map(key => (
          <TipChip key={key} icon={ICON.tickets}>
            {key}
          </TipChip>
        ))}
        {a.model && <TipChip>{a.model}</TipChip>}
        <TipChip>ctx {Math.round(ctxPct(a))}%</TipChip>
        {a.toReview ? <TipChip>{a.toReview} to review</TipChip> : null}
      </span>
    </>
  )
}

function TipLabel({ children }: { children: ComponentChildren }) {
  return (
    <span class="sub" style={{ fontWeight: 600, marginRight: 6 }}>
      {children}
    </span>
  )
}

function MonitorTip({ a, m }: { a: Agent; m: Monitor }) {
  const [, state] = MON_STATE[m.state]
  return (
    <>
      <TipHead>
        {monKind(m)} · {state.toUpperCase()}
      </TipHead>
      <span class="tip-text">{m.description}</span>
      {m.event?.line && <span class="tip-text sub" style={{ fontSize: 11.5 }}>{m.event.line}</span>}
      <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <TipChip>{a.title}</TipChip>
        {a.repo && <TipChip>{a.repo}</TipChip>}
        <TipChip>started {ago(m.startedAt)} ago</TipChip>
      </span>
    </>
  )
}

const LANES: Lane[] = [Lane.Needs, Lane.Working, Lane.Done, Lane.Idle]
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
