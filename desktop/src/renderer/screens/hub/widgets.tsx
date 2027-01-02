import type { ComponentChildren, FunctionComponent } from 'preact'
import { memo } from 'preact/compat'
import { useMemo } from 'preact/hooks'
import { BoardIdle, MonitorsShow, PipelinesShow, PrsShow, SessionsShow, TerminalSession, TicketsShow, type WidgetType } from '../../../../../backend/services/workspace/hub/layout.ts'
import { agentAt } from '../../agentids.ts'
import { type Agent, type Note, type ProposalSummary, RunGroup, Screen, State, go, openAgent, useLive, useOnce } from '../../api.ts'
import { type Got, actOn, useGotCurrent, useGotLast, useGotOn } from '../../endpoints.ts'
import { countOf } from '../../fold.ts'
import { plainText } from '../../markdown.ts'
import { Badge, Check, Ink, MarkedState, Pill, StateWords, Tag } from '../../parts.tsx'
import { useSameList } from '../../samelist.ts'
import { type Look, STATE, Tone, needsYou } from '../../states.ts'
import { prRef, sameUrl } from '../../../../../backend/core/pr-label.ts'
import { aboutOf, actionOf, doingOf, hasFailed, lookOfApproval } from '../approval-look.ts'
import { useBoardRefresh } from '../board-refresh.ts'
import { nameOf } from '../board.tsx'
import { Canvas } from '../diagrams.tsx'
import { STATE as DRAFT, type Draft, DraftState } from '../draft-model.ts'
import type { Pipeline, Pr } from '../../../../../backend/services/monitors/api.ts'
import { numberOf, refOf, repoOf } from '../pipeline-jobs-model.ts'
import { PipeAct, PipeText } from '../pipe-status.tsx'
import { tallyOfPr } from '../wheel-model.ts'
import { OpenIcon, Wheel } from '../wheel.tsx'
import { KIND, RUN_LOOK, type Running } from '../running-model.ts'
import { LogsTab } from '../logs/tabs.tsx'
import type { Ticket } from '../../../../../backend/services/tickets/api.ts'
import type { Column } from '../ticket-model.ts'
import { Lane } from '../tickets.tsx'
import { type Col, Frame, type Hot, List, type MenuAct, type Shown, ShownKind, empty, readShown, short, staleHot, useRead } from './frame.tsx'
import { LogTail } from './logtail.tsx'
import { LogWatchers } from './logwatchers.tsx'
import { newestDrawing } from './newest.ts'
import { PeekKind, type WidgetProps, isOn, optionOf } from './peek.ts'
import { TicketBoard, needsJira, useCreateTicket } from './ticketboard.tsx'
import { Button } from '../../button.tsx'
import { Glyph } from '../../icons.tsx'

const txt = (t: ComponentChildren, tone?: Tone, mono = false) => (
  <Ink class={`ellipsis${mono ? ' mono' : ''}`} tone={tone} color="var(--fg)">
    {t}
  </Ink>
)
const name = (t: ComponentChildren, tone?: Tone) => (
  <Ink class="ellipsis hw-name" tone={tone} color="var(--fg)">
    {t}
  </Ink>
)
const age = (at: number | undefined) => <span class="age">{short(at)}</span>
const glyph = (look: Pick<Look, 'glyph' | 'tone'>) => (
  <Ink aria-hidden="true" tone={look.tone}>
    <Glyph mark={look.glyph} />
  </Ink>
)
const hotOf = (n: number, words: string, tone: Tone = Tone.Warn): Hot | null => (n ? { text: `${countOf(n)} ${words}`, tone } : null)
const needsHot = (n: number): Hot | null => (n ? { text: needsYou(n), tone: STATE.needs.tone } : null)

const doingNow = (p: ProposalSummary): string => (p.isRunning ? doingOf(p) : actionOf(p).action)

function Approvals({ chrome, peek, peeked }: WidgetProps) {
  const { snapshot } = useLive()
  const list = (snapshot?.proposals ?? []).filter(p => p.isOnApprovals)
  const on = isOn(peeked, PeekKind.Approval)
  const cols = useMemo<Col<ProposalSummary>[]>(() => [
    { key: 'glyph', width: '14px', cell: p => glyph(lookOfApproval(p)) },
    { key: 'name', width: 'minmax(0, 1fr)', cell: p => name(aboutOf(p), hasFailed(p) ? STATE.failed.tone : p.isRunning ? Tone.Quiet : undefined) },
    { key: 'action', width: '110px', from: 420, cell: p => txt(<StateWords class="flows" mark={lookOfApproval(p).glyph}>{doingNow(p)}</StateWords>, Tone.Quiet) },
    { key: 'where', width: '90px', from: 580, cell: p => txt(p.work.repo, Tone.Quiet, true) },
    { key: 'size', width: 'minmax(0, .6fr)', from: 700, cell: p => txt(actionOf(p).detail, Tone.Quiet, true) },
    { key: 'age', width: '28px', isEnd: true, cell: p => age(p.at) },
    {
      key: 'act',
      width: '60px',
      cell: p => (
        <Button size="small" onClick={() => peek({ kind: PeekKind.Approval, id: p.id })}>
          Review
        </Button>
      ),
    },
  ], [peek])
  const shown: Shown | null = !snapshot ? { kind: ShownKind.Loading } : list.length ? null : empty('Nothing to approve.')
  return (
    <Frame chrome={chrome} count={snapshot ? list.length : undefined} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={p => p.id} label={p => `${aboutOf(p)} · ${doingNow(p)}`} open={p => peek({ kind: PeekKind.Approval, id: p.id })} isOn={p => on(p.id)} />
    </Frame>
  )
}

const NOTE_COLS: Col<Note>[] = [
  { key: 'g', width: '12px', cell: () => glyph({ glyph: '●', tone: Tone.Note }) },
  { key: 'name', width: 'minmax(0, 1fr)', cell: n => name(n.title || plainText(n.message)) },
  { key: 'msg', width: 'minmax(0, 1.3fr)', from: 430, cell: n => txt(plainText(n.message), Tone.Quiet) },
  { key: 'age', width: '28px', isEnd: true, cell: n => age(n.at) },
]

function Notes({ chrome, peek, peeked }: WidgetProps) {
  const { snapshot } = useLive()
  const notes = snapshot?.notes ?? []
  const on = isOn(peeked, PeekKind.Note)
  const shown: Shown | null = !snapshot ? { kind: ShownKind.Loading } : notes.length ? null : empty('No notes.')
  return (
    <Frame chrome={chrome} count={snapshot ? notes.length : undefined} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={notes} cols={NOTE_COLS} keyOf={n => n.file} label={n => plainText(n.message)} open={n => peek({ kind: PeekKind.Note, id: n.file })} isOn={n => on(n.file)} />
    </Frame>
  )
}

const LANE_ORDER: State[] = [State.Needs, State.Working, State.Done, State.Idle]
const doing = (a: Agent): string => (a.state === State.Needs ? a.last?.text || STATE.needs.name : a.recap || a.last?.text || '')
const doingText = (a: Agent, words: string) => (
  <Ink class="ellipsis" tone={a.lane === State.Needs ? undefined : Tone.Quiet} color="var(--soft)">
    {words}
  </Ink>
)
const byLane = (a: Agent, b: Agent) => LANE_ORDER.indexOf(a.lane ?? State.Idle) - LANE_ORDER.indexOf(b.lane ?? State.Idle) || b.stateSince - a.stateSince

const SESSION_COLS: Col<Agent>[] = [
  { key: 'g', width: '12px', cell: a => glyph(STATE[a.lane ?? State.Idle]) },
  { key: 'name', width: 'minmax(0, 1fr)', cell: a => name(nameOf(a)) },
  { key: 'repo', width: '92px', from: 600, cell: a => txt(a.repo, Tone.Quiet, true) },
  { key: 'doing', width: 'minmax(0, 1fr)', from: 430, cell: a => doingText(a, doing(a)) },
  { key: 'age', width: '28px', isEnd: true, cell: a => age(a.stateSince) },
]

function Sessions({ chrome, peek, peeked }: WidgetProps) {
  const { snapshot } = useLive()
  const show = optionOf(chrome)
  const all = (snapshot?.agents ?? []).filter(a => a.lane !== null)
  const list = all.filter(a => show === SessionsShow.All || a.lane === State.Needs || (show === SessionsShow.Live && a.lane === State.Working)).sort(byLane)
  const needs = all.filter(a => a.lane === State.Needs).length
  const on = isOn(peeked, PeekKind.Agent)
  const shown: Shown | null = !snapshot ? { kind: ShownKind.Loading } : list.length ? null : empty('No sessions here.')
  return (
    <Frame chrome={chrome} count={snapshot ? list.length : undefined} hot={needsHot(needs)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={SESSION_COLS} keyOf={a => a.id} label={a => a.title} open={a => peek({ kind: PeekKind.Agent, id: a.id })} isOn={a => on(a.id)} />
    </Frame>
  )
}

const FOUR_LANES_PX = 826

const LaneCard = memo(({ a, isOn, peek }: { a: Agent; isOn: boolean; peek: WidgetProps['peek'] }) => (
  <button type="button" class={`card small${isOn ? ' sel' : ''}`} data-tone={a.lane === State.Needs ? Tone.Warn : undefined} aria-label={`Open ${a.title}`} onClick={() => peek({ kind: PeekKind.Agent, id: a.id })}>
    <span class="hw-card-top">
      <span class="ellipsis grow hw-name">{a.title}</span>
      {age(a.stateSince)}
    </span>
    {doingText(a, doing(a) || a.repo)}
  </button>
))

function Board({ chrome, peek, peeked }: WidgetProps) {
  const { snapshot } = useLive()
  const four = chrome.px >= FOUR_LANES_PX && optionOf(chrome) !== BoardIdle.Off
  const agents = (snapshot?.agents ?? []).filter(a => a.lane !== null)
  const of = (states: State[]) => agents.filter(a => a.lane !== null && states.includes(a.lane)).sort((a, b) => b.stateSince - a.stateSince)
  const lanes: [Look, Agent[]][] = [
    [STATE.needs, of([State.Needs])],
    [STATE.working, of([State.Working])],
    [STATE.done, of(four ? [State.Done] : [State.Done, State.Idle])],
    ...(four ? [[STATE.idle, of([State.Idle])] as [Look, Agent[]]] : []),
  ]
  const on = isOn(peeked, PeekKind.Agent)
  return (
    <Frame chrome={{ ...chrome, isBare: true }} shown={snapshot ? null : { kind: ShownKind.Loading }}>
      <div class="hw-lanes">
        {lanes.map(([look, list]) => (
          <section key={look.name} aria-label={look.name} class="lane small">
            <h3>
              <Badge look={look} isSmall isStill={!list.length} />
              <Pill>{list.length}</Pill>
            </h3>
            <div class="hw-cards">
              {list.map(a => (
                <LaneCard key={a.id} a={a} isOn={on(a.id)} peek={peek} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </Frame>
  )
}

const reviewOf = (p: Pr): [string, Tone] => {
  if (p.review) return ['you', Tone.Warn]
  if (p.reviews.changes) return ['changes', Tone.Warn]
  const got = p.reviews.approvedBy?.length ?? 0
  const need = p.reviews.required
  if (!need) return got ? [`${got}/${got}`, Tone.Ok] : ['—', Tone.Quiet]
  return [`${got}/${need}`, got >= need ? Tone.Ok : Tone.Quiet]
}

const WHEEL = 'minmax(64px, max-content)'

const PR_COLS: Col<Pr>[] = [
  { key: 'ref', width: '40px', cell: p => txt(prRef(p.forge, p.number), Tone.Link, true) },
  { key: 'open', width: '22px', from: 280, cell: p => <OpenIcon url={p.url} label={`Open ${prRef(p.forge, p.number)}`} /> },
  { key: 'name', width: 'minmax(0, 1fr)', cell: p => name(p.title) },
  { key: 'repo', width: '84px', from: 440, cell: p => txt(p.repo.split('/').pop(), Tone.Quiet, true) },
  { key: 'checks', width: WHEEL, cell: p => <Wheel tally={tallyOfPr(p.pipeline)} /> },
  { key: 'review', width: '54px', from: 340, cell: p => txt(reviewOf(p)[0], reviewOf(p)[1], true) },
  { key: 'behind', width: '22px', from: 420, cell: p => txt(p.branch.behind ? `↓${p.branch.behind}` : '', Tone.Caution, true) },
]

function Prs({ chrome }: WidgetProps) {
  const r = useRead(useGotLast('GET /v1/prs'))
  const show = optionOf(chrome)
  const list = (r.data?.prs ?? []).filter(p => show === PrsShow.All || (show === PrsShow.Mine ? p.mine : p.review))
  const toReview = (r.data?.prs ?? []).filter(p => p.review).length
  const shown = readShown(r, 'your PRs') ?? (list.length ? null : empty('No PRs here.'))
  return (
    <Frame chrome={chrome} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(toReview, 'to review')} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={PR_COLS} keyOf={p => p.url} label={p => p.title} />
    </Frame>
  )
}

const target = (p: Pipeline) => (
  <span class="ellipsis mono" title={[p.project, refOf(p), numberOf(p)].join(' ')}>
    {repoOf(p)} {refOf(p)}
  </span>
)
const PIPELINE_COLS: Col<Pipeline>[] = [
  { key: 'target', width: 'minmax(0, 1fr)', to: 340, cell: target },
  { key: 'target', width: 'minmax(0, 124px)', from: 340, cell: target },
  { key: 'number', width: 'fit-content(96px)', from: 340, cell: p => txt(numberOf(p), Tone.Quiet, true) },
  { key: 'wheel', width: WHEEL, cell: p => <Wheel tally={p.tally ?? null} /> },
  { key: 'state', width: 'minmax(0, 1.2fr)', from: 380, cell: p => p.tally && <PipeText tally={p.tally} pipes={[p]} /> },
  { key: 'act', width: 'minmax(52px, max-content)', cell: p => p.tally && <PipeAct tally={p.tally} pipes={[p]} /> },
  { key: 'age', width: '28px', from: 300, isEnd: true, cell: p => age(p.at) },
]

function Pipelines({ chrome }: WidgetProps) {
  const r = useRead(useGotCurrent('GET /v1/pipelines'))
  const show = optionOf(chrome)
  const live = (r.data?.pipelines ?? []).filter(p => !p.isAged)
  const waits = (p: Pipeline) => p.gates.some(g => !g.isSkipped)
  const list = live.filter(p => show === PipelinesShow.All || waits(p) || p.state === 'failed' || (p.tally?.failed ?? 0) > 0)
  const gates = live.filter(waits).length
  const shown = readShown(r, 'the pipelines') ?? (list.length ? null : empty('Nothing waits or fails.'))
  return (
    <Frame chrome={chrome} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(gates, gates === 1 ? 'waits' : 'wait')} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={PIPELINE_COLS} keyOf={p => p.key} label={p => [p.project, refOf(p), numberOf(p)].join(' ')} />
    </Frame>
  )
}

type Watched = Pr | Pipeline | undefined
const tallyOf = (w: Watched) => (!w ? null : 'pipeline' in w ? tallyOfPr(w.pipeline) : (w.tally ?? null))
const MONITOR_COLS: Col<Running, Watched>[] = [
  { key: 'g', width: '12px', cell: m => glyph(RUN_LOOK[m.state]) },
  { key: 'kind', width: '28px', from: 280, to: 440, cell: m => <span class="sub hw-aside">{m.kind === 'pipe' ? 'Pipe' : KIND[m.kind]}</span> },
  { key: 'kind', width: '42px', from: 440, to: 640, cell: m => <span class="sub hw-aside">{KIND[m.kind]}</span> },
  { key: 'kind', width: '60px', from: 640, cell: m => <Tag>{KIND[m.kind]}</Tag> },
  { key: 'open', width: '22px', from: 280, cell: m => m.url && <OpenIcon url={m.url} label={`Open ${m.target || m.title} in the browser`} /> },
  { key: 'target', width: 'minmax(0, 1fr)', cell: m => txt(m.target || m.title, undefined, true) },
  { key: 'event', width: 'minmax(0, 1.4fr)', from: 380, cell: m => txt(m.lastEvent?.line ?? '', Tone.Quiet) },
  { key: 'wheel', width: WHEEL, cell: (_, watched) => <Wheel tally={tallyOf(watched)} /> },
  { key: 'age', width: '28px', from: 300, isEnd: true, cell: m => age(m.lastEvent?.at ?? m.startedAt) },
]

function Monitors({ chrome, peek, peeked }: WidgetProps) {
  const r = useRead(useGotLast('GET /v1/monitors'))
  const show = optionOf(chrome)
  const running = (r.data?.monitors ?? []).filter(m => m.group !== RunGroup.Ended)
  const list = running.filter(m => show === MonitorsShow.All || m.group === RunGroup.Needs)
  const needs = running.filter(m => m.group === RunGroup.Needs).length
  const on = isOn(peeked, PeekKind.Monitor)
  const prs = useRead(useGotLast('GET /v1/prs')).data?.prs ?? []
  const pipes = useRead(useGotLast('GET /v1/pipelines')).data?.pipelines ?? []
  const watchedBy = (m: Running): Watched => prs.find(p => sameUrl(p.url) === sameUrl(m.url ?? '')) ?? pipes.find(p => p.url === m.url)
  const add: MenuAct = { name: 'Add a monitor', run: () => peek({ kind: PeekKind.NewMonitor, id: '' }) }
  const shown = readShown(r, 'the monitors') ?? (list.length ? null : { kind: ShownKind.Empty, text: 'Nothing is being watched.', act: add })
  return (
    <Frame chrome={chrome} acts={chrome.editing ? [] : [add]} count={r.data ? list.length : undefined} hot={staleHot(r) ?? needsHot(needs)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} also={watchedBy} cols={MONITOR_COLS} keyOf={m => m.key} label={m => m.target || m.title} open={m => peek({ kind: PeekKind.Monitor, id: m.key })} isOn={m => on(m.key)} />
    </Frame>
  )
}

const agentsOn = (t: Ticket) => Object.values(t.agents).filter((x): x is string => !!x)

const lookOfTicket = (t: Ticket, a: Agent | undefined): Look => (a ? STATE[a.lane ?? a.state] : agentsOn(t).length ? STATE.ended : STATE.idle)
function agentCell(t: Ticket, a: Agent | undefined): ComponentChildren {
  const look = lookOfTicket(t, a)
  return agentsOn(t).length > 0 && txt(<MarkedState>{`${look.glyph} ${look.name.toLowerCase()}`}</MarkedState>, look.tone)
}
const NO_COLUMNS: readonly Column[] = []

function Tickets({ chrome, peek, peeked }: WidgetProps) {
  const create = useCreateTicket({ chrome, peek, peeked })
  const { snapshot } = useLive()
  const r = useRead(useGotCurrent('GET /v1/tickets'))
  useBoardRefresh(!!r.data?.board, r.data?.fetchedAt ?? 0)
  const show = optionOf(chrome)
  const list = (r.data?.tickets ?? []).filter(t => show === TicketsShow.All || (show === TicketsShow.Mine ? t.lane === Lane.Mine : !agentsOn(t).length))
  const on = isOn(peeked, PeekKind.Ticket)
  const agentOf = (t: Ticket) => agentsOn(t).map(id => snapshot?.agents.find(a => a.id === id)).find(Boolean)
  const fresh = list.filter(t => !agentsOn(t).length).length
  const columns = useSameList(r.data?.board?.columns ?? NO_COLUMNS, c => c.id)
  const cols = useMemo<Col<Ticket, Agent | undefined>[]>(() => [
    { key: 'key', width: '64px', cell: t => txt(t.key, Tone.Link, true) },
    { key: 'name', width: 'minmax(0, 1fr)', cell: t => name(t.title) },
    { key: 'col', width: '76px', from: 440, cell: t => txt(columns.find(c => c.id === t.column)?.name ?? t.column, Tone.Quiet) },
    { key: 'g', width: '12px', to: 440, cell: (t, a) => glyph(lookOfTicket(t, a)) },
    { key: 'agent', width: '84px', from: 440, isEnd: true, cell: agentCell },
  ], [columns])
  const shown = readShown(r, 'the board') ?? needsJira(r.data) ?? (list.length ? null : empty('No tickets here.'))
  return (
    <Frame chrome={chrome} acts={create && [create]} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(show === TicketsShow.Free ? 0 : fresh, 'free', Tone.Quiet)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} also={agentOf} cols={cols} keyOf={t => t.key} label={t => `${t.key} ${t.title}`} open={t => peek({ kind: PeekKind.Ticket, id: t.key })} isOn={t => on(t.key)} />
    </Frame>
  )
}

type DraftRow = Draft

const said = (d: DraftRow, word: string) => {
  const open = d.notes.filter(n => !n.answered).length
  return txt(open ? `${open} ${open === 1 ? 'note' : 'notes'}` : word, DRAFT[d.state].tone)
}
const DRAFT_COLS: Col<DraftRow>[] = [
  { key: 'g', width: '12px', cell: d => glyph(DRAFT[d.state]) },
  { key: 'name', width: 'minmax(0, 1fr)', cell: d => name(d.title || d.ask) },
  { key: 'repo', width: '84px', from: 440, cell: d => txt(d.repo.split('/').pop(), Tone.Quiet, true) },
  { key: 'status', width: '78px', to: 500, isEnd: true, cell: d => said(d, d.state) },
  { key: 'status', width: '116px', from: 500, isEnd: true, cell: d => said(d, DRAFT[d.state].name) },
  { key: 'age', width: '28px', from: 340, isEnd: true, cell: d => age(d.updatedAt) },
]

function Drafts({ chrome, peek, peeked }: WidgetProps) {
  const create = useCreateTicket({ chrome, peek, peeked })
  const r = useRead(useGotLast('GET /v1/tickets/drafts'))
  const list = (r.data?.drafts ?? []).filter(d => d.state !== DraftState.Filed)
  const ready = list.filter(d => d.state === DraftState.Ready).length
  const shown = readShown(r, 'your drafts') ?? (list.length ? null : { kind: ShownKind.Empty, text: 'No drafts.', act: create })
  return (
    <Frame chrome={chrome} acts={create && [create]} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(ready, 'ready', DRAFT.ready.tone)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={DRAFT_COLS} keyOf={d => d.id} label={d => d.title || d.ask} open={d => void go({ screen: Screen.Tickets, tab: 'drafts', id: d.id })} />
    </Frame>
  )
}

type Todo = Got<'GET /v1/todos'>['todos'][number]

function TodoBox({ t }: { t: Todo }) {
  const [busy, once] = useOnce()
  return <Check on={busy} label={`Done: ${t.title}`} disabled={busy} onChange={() => void once(() => actOn('PATCH /v1/todos/{todoId}', { todoId: t.id }, { isDone: true }))} />
}

const TODO_COLS: Col<Todo>[] = [
  { key: 'box', width: '14px', cell: t => <TodoBox t={t} /> },
  { key: 'name', width: 'minmax(0, 1fr)', cell: t => txt(t.title) },
  { key: 'repo', width: '84px', from: 340, cell: t => txt(t.repo, Tone.Quiet, true) },
]

function TodoList({ chrome }: WidgetProps) {
  const r = useRead(useGotCurrent('GET /v1/todos', { done: false }))
  const list = (r.data?.todos ?? []).filter(t => !t.doneAt)
  const shown = readShown(r, 'your list') ?? (list.length ? null : empty('Nothing on your list.'))
  return (
    <Frame chrome={chrome} count={r.data ? list.length : undefined} hot={staleHot(r)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={TODO_COLS} keyOf={t => t.id} label={t => t.title} open={t => void go({ screen: Screen.Todo, id: t.id })} />
    </Frame>
  )
}

const waitingLongest = (agents: readonly Agent[]): Agent | undefined => agents.filter(a => a.lane === State.Needs).sort((a, b) => a.stateSince - b.stateSince)[0]
const sessionFor = (option: string, agents: readonly Agent[]): Agent | undefined => (option === TerminalSession.Waiting ? waitingLongest(agents) : agentAt(agents, option))

const TURNS = 30
const LINES_PER_TURN = 6

function TerminalWidget({ chrome, peek }: WidgetProps) {
  const { snapshot } = useLive()
  const option = optionOf(chrome)
  const a = snapshot ? sessionFor(option, snapshot.agents) : undefined
  const r = useRead(useGotOn([a?.stateSince, a?.last?.text], a, 'GET /v1/agents/{agentId}/transcript', { agentId: a?.id ?? '', limit: TURNS }))
  const turns = [...(r.data?.turns ?? [])].reverse()
  const shown: Shown | null = !snapshot
    ? { kind: ShownKind.Loading }
    : !a
      ? option === TerminalSession.Waiting
        ? empty('No session waits for you.')
        : { kind: ShownKind.Gone, text: 'This agent has ended. Pick another in the ⋯ menu.' }
      : readShown(r, 'the session')
  return (
    <Frame chrome={a ? { ...chrome, open: () => void openAgent(a) } : chrome} hot={staleHot(r) ?? (a?.lane === State.Needs ? { text: STATE.needs.name, tone: STATE.needs.tone } : null)} shown={shown}>
      {a && (
        <div class="hw-term">
          <button type="button" class="hw-lines mono" aria-label={`Open ${a.title}`} onClick={() => void openAgent(a)}>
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
              <Button size="small" onClick={() => void openAgent(a)}>
                Go to session
              </Button>
              <Button kind="main" size="small" onClick={() => peek({ kind: PeekKind.Agent, id: a.id })}>
                Answer
              </Button>
            </div>
          )}
        </div>
      )}
    </Frame>
  )
}

function DiagramsWidget({ chrome }: WidgetProps) {
  const r = useRead(useGotLast('GET /v1/diagrams'))
  const { session, d } = newestDrawing(r.data?.sessions ?? []) ?? {}
  const shown = readShown(r, 'the diagrams') ?? (d ? null : empty('No diagrams yet.'))
  return (
    <Frame chrome={chrome} sub={d?.title} hot={staleHot(r)} shown={shown}>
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
export function useNeedsCount(): { needs: Count; working: Count; failed: Count; watching: Count } {
  const { snapshot } = useLive()
  const pipes = useRead(useGotLast('GET /v1/pipelines'))
  const live = pipes.data ? pipes.data.pipelines.filter(p => !p.isAged) : null
  const c = snapshot?.counts
  const gates = live ? live.filter(p => p.gates.some(g => !g.isSkipped)).length : 0
  const unknown = '–'
  return {
    needs: c ? c.needs + (snapshot?.untrusted?.length ?? 0) + c.proposals + gates : unknown,
    working: c ? c.working : unknown,
    failed: live ? live.filter(p => p.state === 'failed').length : unknown,
    watching: c ? c.watching : unknown,
  }
}
