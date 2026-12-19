import type { ComponentChildren, FunctionComponent } from 'preact'
import { BoardIdle, MonitorsShow, PipelinesShow, PrsShow, SessionsShow, TerminalSession, TicketsShow, type WidgetType } from '../../../../../backend/services/hub/layout.ts'
import { type Agent, ForgeId, type Note, type ProposalSummary, RunGroup, Screen, State, act, enc, go, openAgent, useLive, useOnce } from '../../api.ts'
import { STATE } from '../../ui.tsx'
import { useBoardRefresh } from '../board-refresh.ts'
import { nameOf } from '../board.tsx'
import { Canvas, type DrawnIn } from '../diagrams.tsx'
import { type DraftList, DraftState } from '../draft-model.ts'
import type { PipeList, Pipeline, Pr, PrList } from '../monitors.tsx'
import { numberOf, refOf, repoOf } from '../pipeline-jobs-model.ts'
import { Stages } from '../pipeline-stages.tsx'
import { KIND, type Running, STATE_COLOR, STATE_GLYPH } from '../running-model.ts'
import { LogsTab } from '../logs/tabs.tsx'
import { Lane, type Ticket, type View as TicketView } from '../tickets.tsx'
import { type Col, Frame, type Hot, List, type MenuAct, type Shown, ShownKind, empty, readShown, short, staleHot, useRead } from './frame.tsx'
import { LogTail } from './logtail.tsx'
import { LogWatchers } from './logwatchers.tsx'
import { PeekKind, type WidgetProps, isOn, optionOf } from './peek.ts'
import { TicketBoard, needsJira, useCreateTicket } from './ticketboard.tsx'

const T = 'var(--text)'
const S = 'var(--subtext0)'
const O = 'var(--peach)'
const U = 'var(--blue)'
const G = 'var(--green)'
const R = 'var(--red)'
const Y = 'var(--yellow)'

const txt = (t: ComponentChildren, color = T, mono = false, weight = 400, align: 'left' | 'right' | 'center' = 'left') => (
  <span class={`hw-c${mono ? ' hw-m' : ''}`} style={{ color, fontWeight: weight, textAlign: align }}>
    {t}
  </span>
)
const glyph = (g: string, color: string) => (
  <span aria-hidden="true" style={{ color, textAlign: 'center' }}>
    {g}
  </span>
)
const hotOf = (n: number, words: string, color = O): Hot | null => (n ? { text: `${n} ${words}`, color } : null)

function Approvals({ chrome, peek, peeked }: WidgetProps) {
  const { snapshot } = useLive()
  const list = (snapshot?.proposals ?? []).filter(p => p.isOnApprovals)
  const on = isOn(peeked, PeekKind.Approval)
  const ref = (p: ProposalSummary) => p.headline?.ref || p.work.mr?.ref || p.work.ticket || ''
  const verb = (p: ProposalSummary) => (/push|open/.test(p.kind) ? 'Diff' : 'Read')
  const cols: Col<ProposalSummary>[] = [
    { key: 'name', width: 'minmax(0, 1fr)', cell: p => txt(p.status === 'failed' ? `✗ ${p.headline?.action || p.title}` : p.headline?.action || p.title, p.status === 'failed' ? R : T, false, 500) },
    { key: 'ref', width: '58px', to: 440, cell: p => txt(ref(p), S, true, 400, 'right') },
    { key: 'where', width: '122px', from: 440, cell: p => txt([p.work.repo, ref(p)].filter(Boolean).join(' '), S, true) },
    { key: 'size', width: '52px', from: 500, cell: p => txt(p.headline?.detail ?? '', S, true) },
    { key: 'age', width: '28px', cell: p => txt(short(p.at), S, true, 400, 'right') },
    {
      key: 'act',
      width: '52px',
      cell: p => (
        <button type="button" class="hw-k" onClick={() => peek({ kind: PeekKind.Approval, id: p.id })}>
          {verb(p)}
        </button>
      ),
    },
  ]
  const shown: Shown | null = !snapshot ? { kind: ShownKind.Loading } : list.length ? null : empty('Nothing to approve.')
  return (
    <Frame chrome={chrome} count={snapshot ? list.length : undefined} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={p => p.id} label={p => p.title} open={p => peek({ kind: PeekKind.Approval, id: p.id })} isOn={p => on(p.id)} />
    </Frame>
  )
}

function Notes({ chrome, peek, peeked }: WidgetProps) {
  const { snapshot } = useLive()
  const notes = snapshot?.notes ?? []
  const on = isOn(peeked, PeekKind.Note)
  const cols: Col<Note>[] = [
    { key: 'g', width: '12px', cell: () => glyph('●', 'var(--sky)') },
    { key: 'name', width: 'minmax(0, 1fr)', cell: n => txt(n.title || n.message, T, false, 500) },
    { key: 'msg', width: 'minmax(0, 1.3fr)', from: 430, cell: n => txt(n.message, S) },
    { key: 'age', width: '28px', cell: n => txt(short(n.at), S, true, 400, 'right') },
  ]
  const shown: Shown | null = !snapshot ? { kind: ShownKind.Loading } : notes.length ? null : empty('No notes.')
  return (
    <Frame chrome={chrome} count={snapshot ? notes.length : undefined} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={notes} cols={cols} keyOf={n => n.file} label={n => n.message} open={n => peek({ kind: PeekKind.Note, id: n.file })} isOn={n => on(n.file)} />
    </Frame>
  )
}

const LANE_ORDER: State[] = [State.Needs, State.Working, State.Done, State.Idle]
const doing = (a: Agent): string => (a.state === State.Needs ? a.last?.text || 'Waiting for you' : a.recap || a.last?.text || '')
const byLane = (a: Agent, b: Agent) => LANE_ORDER.indexOf(a.lane ?? State.Idle) - LANE_ORDER.indexOf(b.lane ?? State.Idle) || b.stateSince - a.stateSince

function Sessions({ chrome, peek, peeked }: WidgetProps) {
  const { snapshot } = useLive()
  const show = optionOf(chrome)
  const all = (snapshot?.agents ?? []).filter(a => a.lane !== null)
  const list = all.filter(a => show === SessionsShow.All || a.lane === State.Needs || (show === SessionsShow.Live && a.lane === State.Working)).sort(byLane)
  const needs = all.filter(a => a.lane === State.Needs).length
  const on = isOn(peeked, PeekKind.Agent)
  const cols: Col<Agent>[] = [
    { key: 'g', width: '12px', cell: a => glyph(STATE[a.lane ?? State.Idle].glyph, STATE[a.lane ?? State.Idle].color) },
    { key: 'name', width: 'minmax(0, 1fr)', cell: a => txt(nameOf(a), T, false, 500) },
    { key: 'repo', width: '92px', from: 600, cell: a => txt(a.repo, S, true) },
    { key: 'doing', width: 'minmax(0, 1fr)', from: 430, cell: a => txt(doing(a), a.lane === State.Needs ? O : S, true) },
    { key: 'age', width: '28px', cell: a => txt(short(a.stateSince), S, true, 400, 'right') },
  ]
  const shown: Shown | null = !snapshot ? { kind: ShownKind.Loading } : list.length ? null : empty('No sessions here.')
  return (
    <Frame chrome={chrome} count={snapshot ? list.length : undefined} hot={hotOf(needs, needs === 1 ? 'needs you' : 'need you')} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={a => a.id} label={a => a.title} open={a => peek({ kind: PeekKind.Agent, id: a.id })} isHot={a => a.lane === State.Needs} isOn={a => on(a.id)} />
    </Frame>
  )
}

const FOUR_LANES_PX = 826

function Board({ chrome, peek, peeked }: WidgetProps) {
  const { snapshot } = useLive()
  const four = chrome.px >= FOUR_LANES_PX && optionOf(chrome) !== BoardIdle.Off
  const agents = (snapshot?.agents ?? []).filter(a => a.lane !== null)
  const of = (states: State[]) => agents.filter(a => a.lane !== null && states.includes(a.lane)).sort((a, b) => b.stateSince - a.stateSince)
  const lanes: [string, string, Agent[]][] = [
    ['Needs you', O, of([State.Needs])],
    ['Working', U, of([State.Working])],
    ['Done', G, of(four ? [State.Done] : [State.Done, State.Idle])],
    ...(four ? [['Idle', S, of([State.Idle])] as [string, string, Agent[]]] : []),
  ]
  const on = isOn(peeked, PeekKind.Agent)
  return (
    <Frame chrome={{ ...chrome, isBare: true }} shown={snapshot ? null : { kind: ShownKind.Loading }}>
      <div class="hw-lanes" style={{ gridTemplateColumns: `repeat(${lanes.length}, minmax(0, 1fr))` }}>
        {lanes.map(([name, color, list]) => (
          <section key={name} aria-label={name} class="hw-lane">
            <h3 style={{ color }}>
              {name}
              <span class="hw-m sub">{list.length}</span>
            </h3>
            <div class="hw-cards">
              {list.map(a => (
                <div key={a.id} class={`hw-card${a.lane === State.Needs ? ' needs' : ''}${on(a.id) ? ' on' : ''}`}>
                  <button type="button" class="hw-hit" aria-label={`Open ${a.title}`} onClick={() => peek({ kind: PeekKind.Agent, id: a.id })} />
                  <div style={{ display: 'flex', gap: 7 }}>
                    <span class="ellipsis" style={{ flex: 1, fontWeight: 500 }}>
                      {a.title}
                    </span>
                    <span class="hw-m sub">{short(a.stateSince)}</span>
                  </div>
                  <div class="hw-m ellipsis" style={{ color: a.lane === State.Needs ? O : S }}>
                    {doing(a) || a.repo}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Frame>
  )
}

const prRef = (p: Pr) => `${p.forge === ForgeId.Gl ? '!' : '#'}${p.number}`
const CHECK: Record<string, [string, string]> = { passed: ['✓', G], success: ['✓', G], failed: ['✗', R], running: ['◐', U], pending: ['◐', U], manual: ['■', O] }
const checksOf = (p: Pr): [string, string] => {
  const [g, c] = CHECK[p.pipeline.state] ?? ['○', S]
  const n = p.pipeline.total ? ` ${p.pipeline.done ?? 0}/${p.pipeline.total}` : ''
  return [`${g}${n}`, c]
}
const reviewOf = (p: Pr): [string, string] => {
  if (p.review) return ['you', O]
  if (p.reviews.changes) return ['changes', O]
  const got = p.reviews.approvedBy?.length ?? 0
  const need = p.reviews.required ?? 1
  return [`${got}/${need}`, got >= need ? G : S]
}

function Prs({ chrome }: WidgetProps) {
  const r = useRead<PrList>('/v1/prs')
  const show = optionOf(chrome)
  const list = (r.data?.prs ?? []).filter(p => show === PrsShow.All || (show === PrsShow.Mine ? p.mine : p.review))
  const toReview = (r.data?.prs ?? []).filter(p => p.review).length
  const cols: Col<Pr>[] = [
    { key: 'ref', width: '40px', cell: p => txt(prRef(p), S, true) },
    { key: 'name', width: 'minmax(0, 1fr)', cell: p => txt(p.title, T, false, 500) },
    { key: 'repo', width: '84px', from: 440, cell: p => txt(p.repo.split('/').pop(), S, true) },
    { key: 'checks', width: '62px', cell: p => txt(checksOf(p)[0], checksOf(p)[1], true) },
    { key: 'review', width: '54px', from: 340, cell: p => txt(reviewOf(p)[0], reviewOf(p)[1], true) },
    { key: 'behind', width: '22px', from: 420, cell: p => txt(p.branch.behind ? `↓${p.branch.behind}` : '', Y, true) },
  ]
  const shown = readShown(r) ?? (list.length ? null : empty('No PRs here.'))
  return (
    <Frame chrome={chrome} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(toReview, 'to review')} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={p => p.url} label={p => p.title} isHot={p => p.review} />
    </Frame>
  )
}

const PIPE_WORDS: Record<string, [string, string]> = { running: ['running', U], failed: ['failed', R], manual: ['waits for you', O], passed: ['passed', S], pending: ['pending', S], canceled: ['canceled', S], skipped: ['skipped', S] }

function GateButton({ p, ask }: { p: Pipeline; ask: (gateKey: string) => void }) {
  const [busy, once] = useOnce()
  const gate = p.gates.find(g => !g.isSkipped)
  if (!gate) return null
  const run = () => (gate.isProduction ? ask(gate.key) : void once(() => act('POST', `/v1/pipelines/${enc(p.key)}/gates/${enc(gate.key)}/run`)))
  return (
    <button type="button" class="hw-k hot" disabled={busy} title={`Run ${gate.name}`} onClick={run}>
      Run
    </button>
  )
}

function Pipelines({ chrome, peek, peeked }: WidgetProps) {
  const on = isOn(peeked, PeekKind.Pipeline)
  const r = useRead<PipeList>('/v1/pipelines')
  const show = optionOf(chrome)
  const live = (r.data?.pipelines ?? []).filter(p => !p.isAged)
  const waits = (p: Pipeline) => p.gates.some(g => !g.isSkipped)
  const list = live.filter(p => show === PipelinesShow.All || waits(p) || p.state === 'failed')
  const gates = live.filter(waits).length
  const target = (p: Pipeline) => (
    <span class="hw-c hw-m" title={[p.project, refOf(p), numberOf(p)].join(' ')}>
      {repoOf(p)} {refOf(p)}
    </span>
  )
  const cols: Col<Pipeline>[] = [
    { key: 'target', width: 'minmax(0, 1fr)', to: 340, cell: target },
    { key: 'target', width: 'minmax(0, 124px)', from: 340, cell: target },
    { key: 'number', width: 'fit-content(96px)', from: 340, cell: p => txt(numberOf(p), S, true) },
    { key: 'stages', width: 'max-content', cell: p => <Stages p={p} /> },
    { key: 'state', width: 'minmax(0, 1fr)', from: 340, cell: p => txt(waits(p) ? `${p.gates.find(g => !g.isSkipped)?.name ?? ''} waits` : p.failed ? `${p.failed} failed` : (PIPE_WORDS[p.state]?.[0] ?? p.state), waits(p) ? O : (PIPE_WORDS[p.state]?.[1] ?? S)) },
    { key: 'age', width: '28px', cell: p => txt(short(p.at), S, true, 400, 'right') },
    { key: 'act', width: '40px', cell: p => <GateButton p={p} ask={gate => peek({ kind: PeekKind.Pipeline, id: p.key, ask: { gate } })} /> },
  ]
  const shown = readShown(r) ?? (list.length ? null : empty('Nothing waits or fails.'))
  return (
    <Frame chrome={chrome} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(gates, gates === 1 ? 'waits' : 'wait')} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={p => p.key} label={p => [p.project, refOf(p), numberOf(p)].join(' ')} open={p => peek({ kind: PeekKind.Pipeline, id: p.key })} isHot={waits} isOn={p => on(p.key)} />
    </Frame>
  )
}

function Monitors({ chrome, peek, peeked }: WidgetProps) {
  const r = useRead<{ monitors: Running[] }>('/v1/monitors')
  const show = optionOf(chrome)
  const running = (r.data?.monitors ?? []).filter(m => m.group !== RunGroup.Ended)
  const list = running.filter(m => show === MonitorsShow.All || m.group === RunGroup.Needs)
  const needs = running.filter(m => m.group === RunGroup.Needs).length
  const on = isOn(peeked, PeekKind.Monitor)
  const cols: Col<Running>[] = [
    { key: 'g', width: '12px', cell: m => glyph(STATE_GLYPH[m.state], STATE_COLOR[m.state]) },
    { key: 'kind', width: '36px', cell: m => txt(KIND[m.kind], S, true) },
    { key: 'target', width: 'minmax(0, 1fr)', cell: m => txt(m.target || m.title, T, true) },
    { key: 'event', width: 'minmax(0, 1.4fr)', from: 340, cell: m => txt(m.lastEvent?.line ?? '', S) },
    { key: 'age', width: '28px', cell: m => txt(short(m.lastEvent?.at ?? m.startedAt), S, true, 400, 'right') },
  ]
  const add: MenuAct = { name: 'Add a monitor', run: () => peek({ kind: PeekKind.NewMonitor, id: '' }) }
  const shown = readShown(r) ?? (list.length ? null : { kind: ShownKind.Empty, text: 'Nothing is being watched.', act: add })
  return (
    <Frame chrome={chrome} acts={chrome.editing ? [] : [add]} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(needs, 'needs you')} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={m => m.key} label={m => m.target || m.title} open={m => peek({ kind: PeekKind.Monitor, id: m.key })} isHot={m => m.group === RunGroup.Needs} isOn={m => on(m.key)} />
    </Frame>
  )
}

const agentsOn = (t: Ticket) => Object.values(t.agents).filter((x): x is string => !!x)

function Tickets({ chrome, peek, peeked }: WidgetProps) {
  const create = useCreateTicket({ chrome, peek, peeked })
  const { snapshot } = useLive()
  const r = useRead<TicketView>('/v1/tickets')
  useBoardRefresh(!!r.data?.board, r.data?.fetchedAt ?? 0)
  const show = optionOf(chrome)
  const list = (r.data?.tickets ?? []).filter(t => show === TicketsShow.All || (show === TicketsShow.Mine ? t.lane === Lane.Mine : !agentsOn(t).length))
  const on = isOn(peeked, PeekKind.Ticket)
  const agentOf = (t: Ticket) => agentsOn(t).map(id => snapshot?.agents.find(a => a.id === id)).find(Boolean)
  const stateOf = (t: Ticket): [string, string, string] => {
    const a = agentOf(t)
    if (!a) return agentsOn(t).length ? ['✓', G, 'ended'] : ['○', S, '']
    const s = STATE[a.lane ?? a.state]
    return [s.glyph, s.color, `${s.glyph} ${a.lane === State.Needs ? 'needs you' : s.name.toLowerCase()}`]
  }
  const fresh = list.filter(t => !agentsOn(t).length).length
  const cols: Col<Ticket>[] = [
    { key: 'key', width: '64px', cell: t => txt(t.key, 'var(--patina)', true) },
    { key: 'name', width: 'minmax(0, 1fr)', cell: t => txt(t.title, T, false, 500) },
    { key: 'col', width: '76px', from: 440, cell: t => txt(r.data?.board?.columns.find(c => c.id === t.column)?.name ?? t.column, S) },
    { key: 'g', width: '12px', to: 440, cell: t => glyph(stateOf(t)[0], stateOf(t)[1]) },
    { key: 'agent', width: '84px', from: 440, cell: t => txt(stateOf(t)[2], stateOf(t)[1], false, 400, 'right') },
  ]
  const shown = readShown(r) ?? needsJira(r.data) ?? (list.length ? null : empty('No tickets here.'))
  return (
    <Frame chrome={chrome} acts={create && [create]} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(show === TicketsShow.Free ? 0 : fresh, 'free', U)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={t => t.key} label={t => `${t.key} ${t.title}`} open={t => peek({ kind: PeekKind.Ticket, id: t.key })} isOn={t => on(t.key)} />
    </Frame>
  )
}

const DRAFT: Record<DraftState, [string, string, string]> = { writing: ['✻', U, 'writing'], revising: ['✻', U, 'revising'], ready: ['✓', G, 'ready'], filing: ['◐', U, 'filing'], refused: ['✗', R, 'refused'], filed: ['✓', S, 'filed'] }
type DraftRow = DraftList['drafts'][number]

function Drafts({ chrome, peek, peeked }: WidgetProps) {
  const create = useCreateTicket({ chrome, peek, peeked })
  const r = useRead<DraftList>('/v1/tickets/drafts')
  const list = (r.data?.drafts ?? []).filter(d => d.state !== DraftState.Filed)
  const ready = list.filter(d => d.state === DraftState.Ready).length
  const st = (d: DraftRow): [string, string, string] => (DRAFT as Partial<Record<string, [string, string, string]>>)[d.state] ?? ['○', S, d.state]
  const cols: Col<DraftRow>[] = [
    { key: 'g', width: '12px', cell: d => glyph(st(d)[0], st(d)[1]) },
    { key: 'name', width: 'minmax(0, 1fr)', cell: d => txt(d.title || d.ask, T, false, 500) },
    { key: 'repo', width: '84px', from: 440, cell: d => txt(d.repo.split('/').pop(), S, true) },
    { key: 'status', width: '78px', cell: d => txt(d.notes.some(n => !n.answered) ? `${d.notes.filter(n => !n.answered).length} notes` : st(d)[2], st(d)[1], false, 400, 'right') },
    { key: 'age', width: '28px', from: 340, cell: d => txt(short(d.updatedAt), S, true, 400, 'right') },
  ]
  const shown = readShown(r) ?? (list.length ? null : { kind: ShownKind.Empty, text: 'No drafts.', act: create })
  return (
    <Frame chrome={chrome} acts={create && [create]} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(ready, 'ready', G)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={d => d.id} label={d => d.title || d.ask} open={d => void go({ screen: Screen.Tickets, tab: 'drafts', id: d.id })} />
    </Frame>
  )
}

type Todo = { id: string; title: string; repo: string; doneAt: number | null }

function TodoBox({ t }: { t: Todo }) {
  const [busy, once] = useOnce()
  return <button type="button" class="hw-check" aria-label={`Done: ${t.title}`} disabled={busy} onClick={() => void once(() => act('PATCH', `/v1/todos/${enc(t.id)}`, { isDone: true }))} />
}

function TodoList({ chrome }: WidgetProps) {
  const r = useRead<{ todos: Todo[] }>('/v1/todos?done=false')
  const list = (r.data?.todos ?? []).filter(t => !t.doneAt)
  const cols: Col<Todo>[] = [
    { key: 'box', width: '12px', cell: t => <TodoBox t={t} /> },
    { key: 'name', width: 'minmax(0, 1fr)', cell: t => txt(t.title) },
    { key: 'repo', width: '84px', from: 340, cell: t => txt(t.repo, S, true) },
  ]
  const shown = readShown(r) ?? (list.length ? null : empty('Nothing on your list.'))
  return (
    <Frame chrome={chrome} count={r.data ? list.length : undefined} hot={staleHot(r)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={t => t.id} label={t => t.title} open={t => void go({ screen: Screen.Todo, id: t.id })} />
    </Frame>
  )
}

const waitingLongest = (agents: readonly Agent[]): Agent | undefined => agents.filter(a => a.lane === State.Needs).sort((a, b) => a.stateSince - b.stateSince)[0]
const sessionFor = (option: string, agents: readonly Agent[]): Agent | undefined => (option === TerminalSession.Waiting ? waitingLongest(agents) : agents.find(a => a.id === option))

type Turn = { role: 'user' | 'assistant' | 'tool'; at: number; text: string }
const TURNS = 30
const LINES_PER_TURN = 6

function TerminalWidget({ chrome, peek }: WidgetProps) {
  const { snapshot } = useLive()
  const option = optionOf(chrome)
  const a = snapshot ? sessionFor(option, snapshot.agents) : undefined
  const r = useRead<{ turns: Turn[] }>(a ? `/v1/agents/${enc(a.id)}/transcript?limit=${TURNS}` : null, [a?.stateSince, a?.last?.text])
  const turns = [...(r.data?.turns ?? [])].reverse()
  const shown: Shown | null = !snapshot
    ? { kind: ShownKind.Loading }
    : !a
      ? option === TerminalSession.Waiting
        ? empty('No session waits for you.')
        : { kind: ShownKind.Gone, text: 'This session has closed. Pick another in the ⋯ menu.' }
      : readShown(r)
  return (
    <Frame chrome={chrome} hot={staleHot(r) ?? (a?.lane === State.Needs ? { text: 'needs you', color: O } : null)} shown={shown}>
      {a && (
        <div class="hw-term">
          <button type="button" class="hw-lines hw-m" aria-label={`Open ${a.title}`} onClick={() => void openAgent(a)}>
            {turns.flatMap(t =>
              t.text
                .split('\n')
                .slice(0, LINES_PER_TURN)
                .map((line, i) => (
                  <span key={`${t.at}-${t.role}-${i}`} class={`hw-line ${t.role}`}>
                    {t.role === 'user' && i === 0 ? `> ${line}` : line || ' '}
                  </span>
                )),
            )}
          </button>
          {a.lane === State.Needs && (
            <div class="hw-acts">
              <button type="button" class="b b-fill" style={{ height: 24, fontSize: 11.5 }} onClick={() => peek({ kind: PeekKind.Agent, id: a.id })}>
                Answer
              </button>
              <button type="button" class="b b-line" style={{ height: 24, fontSize: 11.5 }} onClick={() => void openAgent(a)}>
                Open session
              </button>
            </div>
          )}
        </div>
      )}
    </Frame>
  )
}

function DiagramsWidget({ chrome }: WidgetProps) {
  const r = useRead<{ sessions: DrawnIn[] }>('/v1/diagrams')
  const session = r.data?.sessions.find(s => s.diagrams.length)
  const d = session?.diagrams[session.diagrams.length - 1]
  const shown = readShown(r) ?? (d ? null : empty('No diagrams yet.'))
  return (
    <Frame chrome={chrome} count={d?.title} hot={staleHot(r)} shown={shown}>
      {session && d && (
        <button type="button" class="hw-diagram" aria-label={`Open ${d.title}`} onClick={() => void go({ screen: Screen.Diagrams, agentId: session.id, id: d.id })}>
          <Canvas session={session.id} d={d} zoom="fit" pad={6} />
        </button>
      )}
    </Frame>
  )
}

function Waits({ chrome }: WidgetProps) {
  return <Frame chrome={chrome} shown={{ kind: ShownKind.Waits, text: `Comes with ${chrome.kind.waitsFor ?? 'a later release'}.` }} />
}

export const VIEWS: Record<WidgetType, FunctionComponent<WidgetProps>> = {
  board: Board,
  sessions: Sessions,
  terminal: TerminalWidget,
  console: Waits,
  approvals: Approvals,
  notes: Notes,
  prs: Prs,
  pipelines: Pipelines,
  monitors: Monitors,
  tickets: Tickets,
  'ticket-board': TicketBoard,
  drafts: Drafts,
  todo: TodoList,
  'log-watchers': LogWatchers,
  'log-tail': LogTail,
  outside: Waits,
  diagrams: DiagramsWidget,
  automations: Waits,
}

export const OPENS: Record<WidgetType, { name: string; screen: Screen; tab?: string }> = {
  board: { name: 'Board', screen: Screen.Board },
  sessions: { name: 'Sessions', screen: Screen.Session },
  terminal: { name: 'Session', screen: Screen.Session },
  console: { name: 'Sessions', screen: Screen.Session },
  approvals: { name: 'Approvals', screen: Screen.Approvals },
  notes: { name: 'Approvals', screen: Screen.Approvals },
  prs: { name: 'PRs', screen: Screen.Monitors, tab: 'prs' },
  pipelines: { name: 'Pipelines', screen: Screen.Monitors, tab: 'pipelines' },
  monitors: { name: 'Monitors', screen: Screen.Monitors, tab: 'running' },
  tickets: { name: 'Tickets', screen: Screen.Tickets },
  'ticket-board': { name: 'Tickets', screen: Screen.Tickets },
  drafts: { name: 'Drafts', screen: Screen.Tickets, tab: 'drafts' },
  todo: { name: 'Todo', screen: Screen.Todo },
  'log-watchers': { name: 'Log watchers', screen: Screen.Logs, tab: LogsTab.Watchers },
  'log-tail': { name: 'Logs', screen: Screen.Logs, tab: LogsTab.Live },
  outside: { name: 'Monitors', screen: Screen.Monitors },
  diagrams: { name: 'Diagrams', screen: Screen.Diagrams },
  automations: { name: 'Automations', screen: Screen.Automations },
}

type Count = number | '–'
export function useNeedsCount(): { needs: Count; working: Count; broken: Count; watching: Count } {
  const { snapshot } = useLive()
  const pipes = useRead<PipeList>('/v1/pipelines')
  const live = pipes.data ? pipes.data.pipelines.filter(p => !p.isAged) : null
  const c = snapshot?.counts
  const gates = live ? live.filter(p => p.gates.some(g => !g.isSkipped)).length : 0
  const unknown = '–'
  return {
    needs: c ? c.needs + (snapshot?.untrusted?.length ?? 0) + c.proposals + gates : unknown,
    working: c ? c.working : unknown,
    broken: live ? live.filter(p => p.state === 'failed').length : unknown,
    watching: c ? c.watching : unknown,
  }
}
