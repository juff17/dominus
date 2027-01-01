import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { holds } from '../../../../backend/core/find.ts'
import { laneOrder } from '../../../../backend/agents/order.ts'
import { ownBranch } from '../../../../backend/agents/place.ts'
import { contextPct } from '../../../../backend/settings/context.ts'
import { modelName } from '../../../../backend/settings/models.ts'
import type { AgentRole } from '../../../../backend/agents/roles.ts'
import { type Agent, type AgentPr, type Monitor, MonitorState, Screen, ago, go, openAgent, stopMonitor, useLive } from '../api.ts'
import { countOf } from '../fold.ts'
import { useDom } from '../effects.ts'
import { popAgent, popClicks } from '../windows.ts'
import { PopPageButton } from './popout.tsx'
import { RoleTag } from './roles.tsx'
import { TrustCard } from './trust.tsx'
import { Badge, GlyphBox, Ink, Pill, Row, Shimmer, Tag } from '../parts.tsx'
import { type Look, MONITORS, STATE, Tone, counted } from '../states.ts'
import { Glyph, ICON, Icon } from '../icons.tsx'
import { Empty, HIGH_CONTEXT, Ring, Search, Seg } from '../ui.tsx'
import { KIND, RUN_LOOK } from './running-model.ts'
import { Button, IconButton } from '../button.tsx'
import { PageTools } from '../pagetools.tsx'

export type Named = { title: string; role?: AgentRole | null; prs?: AgentPr[]; tickets?: string[] }

export const nameOf = (a: Agent): string => {
  const branch = ownBranch(a)
  return branch ? `${a.title} ⑂ ${branch}` : a.title
}
export function AgentRefs({ a, refsClass = '' }: { a: Named; refsClass?: string }) {
  const refs = [...(a.prs ?? []).map(p => ({ icon: ICON.pr, text: p.ref })), ...(a.tickets ?? []).map(key => ({ icon: ICON.tickets, text: key }))]
  return refs.map(r => (
    <span key={r.text} class={`agent-ref ${refsClass}`}>
      <Icon d={r.icon} size={12} width={2} />
      <span>{r.text}</span>
    </span>
  ))
}
function AgentWhere({ a }: { a: Named }) {
  if (!a.role && !a.prs?.length && !a.tickets?.length) return null
  return (
    <span class="agent-where">
      <RoleTag role={a.role} />
      <AgentRefs a={a} />
    </span>
  )
}
export function AgentName({ a }: { a: Named }) {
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
const MON_KIND: Record<string, string> = { 'pr-babysit': KIND.pr, 'log-watcher': KIND.logs }
const monKind = (m: Monitor): string => MON_KIND[m.kind] ?? KIND.other
const doingOf = (a: Agent): string => a.cmd || a.prompt.split('\n')[0]
const lookOf = (a: Agent): Look => (a.isStopped ? STATE.stopped : STATE[a.state])

export const Lane = { Needs: 'needs', Working: 'working', Done: 'done', Idle: 'idle' } as const
export type Lane = (typeof Lane)[keyof typeof Lane]

export const BoardView = { Lanes: 'Lanes', List: 'List' } as const
export type BoardView = (typeof BoardView)[keyof typeof BoardView]
export function Board() {
  const { snapshot } = useLive()
  const [q, setQ] = useState('')
  const [view, setView] = useState<BoardView>('Lanes')
  const [hidden, setHidden] = useState<Set<Lane>>(new Set())
  const [isStripHidden, setStripHidden] = useState(false)
  const [hover, setHover] = useState<Hover | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(hoverTimer.current), [])
  const tipBox = useRef<HTMLDivElement>(null)
  useDom(tipBox, () => {
    if (hover && !hover.el.isConnected) setHover(null)
  }, [hover, snapshot, q, view, hidden, isStripHidden])
  const hoverOn = (id: string, el: HTMLElement) => {
    clearTimeout(hoverTimer.current)
    const show = () => {
      if (el.isConnected) setHover({ id, el, ...tipPlace(el.getBoundingClientRect()) })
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
  const match = (a: Agent) => holds(q, [a.title, a.repo, a.branch ?? '', a.prompt, a.cwd])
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
  const chip = (l: Lane, n: number, words: string) => <CountChip look={STATE[l]} n={n} words={words} isOn={!hidden.has(l)} onClick={() => toggle(l)} />
  const tasks = snapshot.agents.filter(a => a.lane !== null).length
  return (
    <main class="main" aria-label="Board">
      <PageTools>
        <span class="sub bar-wide">
          {counted(tasks, 'task')}
        </span>
        <div class="toggles">
          {chip(Lane.Needs, needCount, needCount === 1 ? 'needs you' : 'need you')}
          {chip(Lane.Working, working.length, 'working')}
          {chip(Lane.Done, done.length, 'done')}
          {chip(Lane.Idle, idle.length, 'idle')}
          <CountChip look={MONITORS} n={monitors.length} words={monitors.length === 1 ? 'monitor' : 'monitors'} isOn={!isStripHidden} onClick={() => setStripHidden(!isStripHidden)} />
        </div>
        <span class="grow" />
        <Search label="Filter agents" placeholder="Filter by repo, branch, prompt" value={q} onInput={setQ} width={220} />
        <Seg label="View" value={view} options={[BoardView.Lanes, BoardView.List] as const} onChange={setView} />
        <PopPageButton page="board" />
      </PageTools>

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
            <section class="lane" aria-label="Needs you">
              <h2>
                <Badge look={STATE.needs} />
                <Pill tone={needCount ? Tone.Warn : undefined}>{needCount}</Pill>
                <span class="grow" />
                <span class="sub">oldest first</span>
              </h2>
              {needs.map(a => (
                <button type="button" key={a.id} class="link card" data-tone={Tone.Warn} data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)}>
                  <div class="card-head">
                    <GlyphBox look={STATE.needs} />
                    <span class="grow">
                      <b class="ellipsis">
                        <AgentName a={a} />
                      </b>
                      <span class="sub">
                        {a.need ?? 'input'} · {ago(ageOf(a))}
                      </span>
                    </span>
                  </div>
                  <div class="quote">
                    <span class="clamp3">{a.cmd || a.prompt}</span>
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
              <h2>
                <Badge look={STATE.working} />
                <Pill>{working.length}</Pill>
              </h2>
              {working.map(a => (
                <button type="button" key={a.id} class="link card" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)}>
                  <span class="card-top">
                    <b class="ellipsis grow">
                      <AgentName a={a} />
                    </b>
                    <span class="age">{ago(ageOf(a))}</span>
                    <Ring pct={ctxPct(a)} />
                  </span>
                  <Shimmer class="mono card-doing">{a.cmd || 'Thinking…'}</Shimmer>
                </button>
              ))}
              {!working.length && <Empty>Nothing running.</Empty>}
            </section>
          )}

          {!hidden.has('done') && (
            <section class="lane" aria-label="Done">
              <h2>
                <Badge look={STATE.done} />
                <Pill>{done.length}</Pill>
              </h2>
              {done.slice(0, 4).map(a => (
                <button type="button" key={a.id} class="link card" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)}>
                  <span class="card-top">
                    <b class="ellipsis grow">
                      <AgentName a={a} />
                    </b>
                    <span class="age">{ago(ageOf(a))}</span>
                  </span>
                  <span class="ellipsis">{doingOf(a)}</span>
                  {a.toReview ? (
                    <span class="sub card-note" data-testid="to-review">
                      {a.toReview} {a.toReview === 1 ? 'file' : 'files'} to review
                    </span>
                  ) : null}
                </button>
              ))}
              {done.length > 4 && (
                <div class="lane-older">
                  <span class="sub">{done.length - 4} older</span>
                  {done.slice(4).map(a => (
                    <Row key={a.id} isLine class="sub" data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)}>
                      <Ink tone={STATE.done.tone}><Glyph mark={STATE.done.glyph} /></Ink>
                      <span class="ellipsis">
                        {a.title} · {a.toReview ? `${a.toReview} to review · ` : ''}
                        {doingOf(a)}
                      </span>
                    </Row>
                  ))}
                </div>
              )}
              {!done.length && <Empty>Nothing finished yet.</Empty>}
            </section>
          )}

          {!hidden.has('idle') && (
            <section class="lane" aria-label="Idle">
              <h2>
                <Badge look={STATE.idle} />
                <Pill>{idle.length}</Pill>
              </h2>
              {idle.map(a => (
                <Row key={a.id} class={a.isStopped ? 'agent-row muted' : 'agent-row'} data-agent={a.id} {...popClicks(() => popAgent(a), () => void openAgent(a))} {...hoverProps(a.id)}>
                  <span class="agent-top">
                    <span>
                      <Glyph mark={(a.isStopped ? STATE.stopped : STATE.idle).glyph} />
                    </span>
                    <b class="ellipsis grow">
                      <AgentName a={a} />
                    </b>
                    <span class="age">{ago(ageOf(a))}</span>
                  </span>
                </Row>
              ))}
              {!idle.length && <Empty>No idle agents.</Empty>}
            </section>
          )}
        </div>
      )}

      {!isStripHidden && (
        <section class="strip" aria-label="Monitors">
          <h2>
            <Badge look={MONITORS} />
            <Pill>{monitors.length}</Pill>
            <span class="grow" />
            <button type="button" class="text-link" onClick={() => go({ screen: Screen.Monitors })}>
              Open Monitors
            </button>
          </h2>
          <div class="strip-rows">
            {monitors.map(({ a, m }) => {
              const look = RUN_LOOK[m.state]
              return (
                <div key={m.key} class="row mon-row" data-monitor={m.key} data-tone={look.tone} {...hoverProps(`mon:${m.key}`)}>
                  <Badge look={look} />
                  <span>
                    <Tag>{monKind(m)}</Tag>
                  </span>
                  <span class="ellipsis">
                    <b>{m.description}</b> <span class="sub">{a.repo}</span>
                  </span>
                  <span class="ellipsis sub">{m.event?.line ?? ''}</span>
                  <span class="age">{m.event ? ago(m.event.at) : ''}</span>
                  <span class="mon-do">
                    <Button size="small" onClick={() => openAgent(a)}>
                      Go to session
                    </Button>
                    <IconButton icon={ICON.stop} isSmall isStop label="Stop monitor" onClick={() => void stopMonitor(m, nameOf(a))} />
                  </span>
                </div>
              )
            })}
            {!monitors.length && <Empty isSmall>No monitors running.</Empty>}
          </div>
        </section>
      )}
      {hover && (tipAgent || tipMon) && (
        <div ref={tipBox} role="tooltip" class="tip" style={{ position: 'fixed', left: hover.x, top: hover.y, width: hover.width, transform: hover.isAbove ? 'translateY(-100%)' : undefined }}>
          {tipAgent ? <AgentTip a={tipAgent} /> : tipMon && <MonitorTip a={tipMon.a} m={tipMon.m} />}
        </div>
      )}
    </main>
  )
}

function CountChip({ look, n, words, isOn, onClick }: { look: Look; n: number; words: string; isOn: boolean; onClick: () => void }) {
  return (
    <button type="button" class="toggle-pill" data-tone={look.tone} aria-pressed={isOn} aria-label={`${n} ${words}`} title={`${n} ${words}`} onClick={onClick}>
      <Glyph mark={look.glyph} size={13} />
      {countOf(n)} <span class="bar-wide">{words}</span>
    </button>
  )
}

type Hover = { id: string; el: HTMLElement; x: number; y: number; width: number; isAbove: boolean }
const TIP_DELAY_MS = 250
const TIP_WIDTH = { least: 290, most: 340 }
const TIP_ROOM = 230
const TIP_EDGE = 8

function tipPlace(r: DOMRect): Omit<Hover, 'id' | 'el'> {
  const width = Math.min(TIP_WIDTH.most, Math.max(TIP_WIDTH.least, r.width))
  const isAbove = r.bottom + TIP_ROOM > innerHeight
  return { x: Math.max(TIP_EDGE, Math.min(r.left, innerWidth - width - TIP_EDGE)), y: isAbove ? r.top - 6 : r.bottom + 6, width, isAbove }
}

function TipSaid({ who, look, children }: { who: string; look?: Look; children: ComponentChildren }) {
  return (
    <div class={`tip-said ${look ? '' : 'tip-you'}`} data-tip={who.toLowerCase()}>
      <Ink as="b" tone={look?.tone}>{who}</Ink>
      <div class="tip-body">{children}</div>
    </div>
  )
}

function AgentTip({ a }: { a: Agent }) {
  const asked = a.last?.who === 'you' ? a.last.text : a.prompt
  const said = a.recap || (a.last?.who === 'agent' ? a.last.text : '')
  const branch = a.worktree ? ownBranch(a) || a.worktree : a.branch
  const pct = Math.round(ctxPct(a))
  const isHigh = pct >= HIGH_CONTEXT
  const look = a.isStopped ? STATE.stopped : STATE[a.lane ?? a.state]
  return (
    <>
      {asked && (
        <TipSaid who="You">
          <span class="tip-text">{asked}</span>
        </TipSaid>
      )}
      {(said || a.toReview || !asked) && (
        <TipSaid who={a.recap ? 'Recap' : 'Agent'} look={look}>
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
          <span class={isHigh ? 'in-tone' : ''} data-tone={Tone.Warn}>
            {pct}%
          </span>
        </span>
      </div>
      <div class={`tip-bar ${isHigh ? 'high' : ''}`} role="img" aria-label={`Context ${pct}% used`}>
        <div style={{ width: `${pct}%` }} />
      </div>
    </>
  )
}

function MonitorTip({ a, m }: { a: Agent; m: Monitor }) {
  return (
    <>
      <TipSaid who={monKind(m)} look={RUN_LOOK[m.state]}>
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
    <div class="agent-list">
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
            const s = lookOf(a)
            return (
              <tr
                key={a.id}
                data-agent={a.id}
                tabIndex={0}
                {...popClicks(() => popAgent(a), () => void openAgent(a))}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    void openAgent(a)
                  }
                }}
              >
                <td>
                  <Badge look={s} />
                </td>
                <td>
                  <b>
                    <AgentName a={a} />
                  </b>
                </td>
                <td class="mono ellipsis">{doingOf(a)}</td>
                <td>
                  <span class="age">{ago(ageOf(a))}</span>
                </td>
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
