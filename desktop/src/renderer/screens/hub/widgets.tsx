import type { ComponentChildren, FunctionComponent } from 'preact'
import { BoardIdle, MonitorsShow, PipelinesShow, PrsShow, SessionsShow, TerminalSession, TicketsShow, type WidgetType } from '../../../../../backend/services/hub/layout.ts'
import { type Agent, type Note, type ProposalSummary, RunGroup, Screen, State, act, enc, go, openAgent, useLive, useOnce } from '../../api.ts'
import { plainText } from '../../markdown.ts'
import { Badge, Check, Ink, Pill, Tag } from '../../parts.tsx'
import { type Look, STATE, Tone, needsYou } from '../../states.ts'
import { prRef, sameUrl } from '../../../../../backend/core/pr-label.ts'
import { useBoardRefresh } from '../board-refresh.ts'
import { nameOf } from '../board.tsx'
import { Canvas, type DrawnIn } from '../diagrams.tsx'
import { STATE as DRAFT, type DraftList, DraftState } from '../draft-model.ts'
import type { PipeList, Pipeline, Pr, PrList } from '../monitors.tsx'
import { numberOf, refOf, repoOf } from '../pipeline-jobs-model.ts'
import { PipeAct, PipeText } from '../pipe-status.tsx'
import { tallyOfPr } from '../wheel-model.ts'
import { OpenIcon, Wheel } from '../wheel.tsx'
import { KIND, RUN_LOOK, type Running } from '../running-model.ts'
import { LogsTab } from '../logs/tabs.tsx'
import { Lane, type Ticket, type View as TicketView } from '../tickets.tsx'
import { type Col, Frame, type Hot, List, type MenuAct, type Shown, ShownKind, empty, readShown, short, staleHot, useRead } from './frame.tsx'
import { LogTail } from './logtail.tsx'
import { LogWatchers } from './logwatchers.tsx'
import { PeekKind, type WidgetProps, isOn, optionOf } from './peek.ts'
import { TicketBoard, needsJira, useCreateTicket } from './ticketboard.tsx'
import { Button } from '../../button.tsx'
import { Glyph, Marked, type Mark } from '../../icons.tsx'

const T = 'var(--fg)'
const S = 'var(--sub)'
const O = 'var(--warn)'
const G = 'var(--ok)'
const Y = 'var(--caution)'

const txt = (t: ComponentChildren, color = T, mono = false) => (
  <Ink class={`ellipsis${mono ? ' mono' : ''}`} color={color}>
    {t}
  </Ink>
)
const name = (t: ComponentChildren, color = T) => (
  <Ink class="ellipsis hw-name" color={color}>
    {t}
  </Ink>
)
const age = (at: number | undefined) => <span class="age">{short(at)}</span>
const glyph = (g: Mark, color: string) => (
  <Ink aria-hidden="true" color={color}>
    <Glyph mark={g} />
  </Ink>
)
const hotOf = (n: number, words: string, color = O): Hot | null => (n ? { text: `${n} ${words}`, color } : null)
const needsHot = (n: number): Hot | null => (n ? { text: needsYou(n), color: STATE.needs.color } : null)

function Approvals({ chrome, peek, peeked }: WidgetProps) {
  const { snapshot } = useLive()
  const list = (snapshot?.proposals ?? []).filter(p => p.isOnApprovals)
  const on = isOn(peeked, PeekKind.Approval)
  const ref = (p: ProposalSummary) => p.headline?.ref || p.work.mr?.ref || p.work.ticket || ''
  const said = (p: ProposalSummary) => p.headline?.action || p.title
  const action = (p: ProposalSummary) => (p.status === 'failed' ? name(<Marked>{`${STATE.failed.glyph} ${said(p)}`}</Marked>, STATE.failed.color) : name(said(p)))
  const cols: Col<ProposalSummary>[] = [
    { key: 'name', width: 'minmax(0, 1fr)', to: 500, cell: action },
    { key: 'name', width: '120px', from: 500, cell: action },
    { key: 'ref', width: '50px', to: 440, cell: p => txt(ref(p), S, true) },
    { key: 'where', width: '122px', from: 440, cell: p => txt([p.work.repo, ref(p)].filter(Boolean).join(' '), S, true) },
    { key: 'size', width: 'minmax(0, 1fr)', from: 500, cell: p => txt(p.headline?.detail ?? '', S, true) },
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
    { key: 'g', width: '12px', cell: () => glyph('●', 'var(--note)') },
    { key: 'name', width: 'minmax(0, 1fr)', cell: n => name(n.title || plainText(n.message)) },
    { key: 'msg', width: 'minmax(0, 1.3fr)', from: 430, cell: n => txt(plainText(n.message), S) },
    { key: 'age', width: '28px', isEnd: true, cell: n => age(n.at) },
  ]
  const shown: Shown | null = !snapshot ? { kind: ShownKind.Loading } : notes.length ? null : empty('No notes.')
  return (
    <Frame chrome={chrome} count={snapshot ? notes.length : undefined} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={notes} cols={cols} keyOf={n => n.file} label={n => plainText(n.message)} open={n => peek({ kind: PeekKind.Note, id: n.file })} isOn={n => on(n.file)} />
    </Frame>
  )
}

const LANE_ORDER: State[] = [State.Needs, State.Working, State.Done, State.Idle]
const doing = (a: Agent): string => (a.state === State.Needs ? a.last?.text || STATE.needs.name : a.recap || a.last?.text || '')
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
    { key: 'name', width: 'minmax(0, 1fr)', cell: a => name(nameOf(a)) },
    { key: 'repo', width: '92px', from: 600, cell: a => txt(a.repo, S, true) },
    { key: 'doing', width: 'minmax(0, 1fr)', from: 430, cell: a => txt(doing(a), a.lane === State.Needs ? 'var(--soft)' : S) },
    { key: 'age', width: '28px', isEnd: true, cell: a => age(a.stateSince) },
  ]
  const shown: Shown | null = !snapshot ? { kind: ShownKind.Loading } : list.length ? null : empty('No sessions here.')
  return (
    <Frame chrome={chrome} count={snapshot ? list.length : undefined} hot={needsHot(needs)} shown={shown}>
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
              <Badge look={look} isSmall />
              <Pill>{list.length}</Pill>
            </h3>
            <div class="hw-cards">
              {list.map(a => (
                <button type="button" key={a.id} class={`card small${on(a.id) ? ' sel' : ''}`} data-tone={a.lane === State.Needs ? Tone.Warn : undefined} aria-label={`Open ${a.title}`} onClick={() => peek({ kind: PeekKind.Agent, id: a.id })}>
                  <span class="hw-card-top">
                    <span class="ellipsis grow hw-name">{a.title}</span>
                    {age(a.stateSince)}
                  </span>
                  <Ink class="ellipsis" color={a.lane === State.Needs ? 'var(--soft)' : S}>
                    {doing(a) || a.repo}
                  </Ink>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Frame>
  )
}

const reviewOf = (p: Pr): [string, string] => {
  if (p.review) return ['you', O]
  if (p.reviews.changes) return ['changes', O]
  const got = p.reviews.approvedBy?.length ?? 0
  const need = p.reviews.required
  if (!need) return got ? [`${got}/${got}`, G] : ['—', S]
  return [`${got}/${need}`, got >= need ? G : S]
}

const WHEEL = 'minmax(64px, max-content)'

function Prs({ chrome }: WidgetProps) {
  const r = useRead<PrList>('/v1/prs')
  const show = optionOf(chrome)
  const list = (r.data?.prs ?? []).filter(p => show === PrsShow.All || (show === PrsShow.Mine ? p.mine : p.review))
  const toReview = (r.data?.prs ?? []).filter(p => p.review).length
  const cols: Col<Pr>[] = [
    { key: 'ref', width: '40px', cell: p => txt(prRef(p.forge, p.number), S, true) },
    { key: 'open', width: '22px', from: 280, cell: p => <OpenIcon url={p.url} label={`Open ${prRef(p.forge, p.number)}`} /> },
    { key: 'name', width: 'minmax(0, 1fr)', cell: p => name(p.title) },
    { key: 'repo', width: '84px', from: 440, cell: p => txt(p.repo.split('/').pop(), S, true) },
    { key: 'checks', width: WHEEL, cell: p => <Wheel tally={tallyOfPr(p.pipeline)} /> },
    { key: 'review', width: '54px', from: 340, cell: p => txt(reviewOf(p)[0], reviewOf(p)[1], true) },
    { key: 'behind', width: '22px', from: 420, cell: p => txt(p.branch.behind ? `↓${p.branch.behind}` : '', Y, true) },
  ]
  const shown = readShown(r, 'your PRs') ?? (list.length ? null : empty('No PRs here.'))
  return (
    <Frame chrome={chrome} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(toReview, 'to review')} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={p => p.url} label={p => p.title} isHot={p => p.review} />
    </Frame>
  )
}

function Pipelines({ chrome }: WidgetProps) {
  const r = useRead<PipeList>('/v1/pipelines')
  const show = optionOf(chrome)
  const live = (r.data?.pipelines ?? []).filter(p => !p.isAged)
  const waits = (p: Pipeline) => p.gates.some(g => !g.isSkipped)
  const list = live.filter(p => show === PipelinesShow.All || waits(p) || p.state === 'failed' || (p.tally?.failed ?? 0) > 0)
  const gates = live.filter(waits).length
  const target = (p: Pipeline) => (
    <span class="ellipsis mono" title={[p.project, refOf(p), numberOf(p)].join(' ')}>
      {repoOf(p)} {refOf(p)}
    </span>
  )
  const cols: Col<Pipeline>[] = [
    { key: 'target', width: 'minmax(0, 1fr)', to: 340, cell: target },
    { key: 'target', width: 'minmax(0, 124px)', from: 340, cell: target },
    { key: 'number', width: 'fit-content(96px)', from: 340, cell: p => txt(numberOf(p), S, true) },
    { key: 'wheel', width: WHEEL, cell: p => <Wheel tally={p.tally ?? null} /> },
    { key: 'state', width: 'minmax(0, 1.2fr)', from: 380, cell: p => p.tally && <PipeText tally={p.tally} pipes={[p]} /> },
    { key: 'act', width: 'minmax(52px, max-content)', cell: p => p.tally && <PipeAct tally={p.tally} pipes={[p]} /> },
    { key: 'age', width: '28px', from: 300, isEnd: true, cell: p => age(p.at) },
  ]
  const shown = readShown(r, 'the pipelines') ?? (list.length ? null : empty('Nothing waits or fails.'))
  return (
    <Frame chrome={chrome} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(gates, gates === 1 ? 'waits' : 'wait')} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={p => p.key} label={p => [p.project, refOf(p), numberOf(p)].join(' ')} isHot={waits} />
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
  const prs = useRead<PrList>('/v1/prs').data?.prs ?? []
  const pipes = useRead<PipeList>('/v1/pipelines').data?.pipelines ?? []
  const tallyFor = (m: Running) => {
    const pr = prs.find(p => sameUrl(p.url) === sameUrl(m.url ?? ''))
    return pr ? tallyOfPr(pr.pipeline) : (pipes.find(p => p.url === m.url)?.tally ?? null)
  }
  const cols: Col<Running>[] = [
    { key: 'g', width: '12px', cell: m => glyph(RUN_LOOK[m.state].glyph, RUN_LOOK[m.state].color) },
    { key: 'kind', width: '28px', from: 280, to: 440, cell: m => <span class="sub hw-aside">{m.kind === 'pipe' ? 'Pipe' : KIND[m.kind]}</span> },
    { key: 'kind', width: '42px', from: 440, to: 640, cell: m => <span class="sub hw-aside">{KIND[m.kind]}</span> },
    { key: 'kind', width: '60px', from: 640, cell: m => <Tag>{KIND[m.kind]}</Tag> },
    { key: 'open', width: '22px', from: 280, cell: m => m.url && <OpenIcon url={m.url} label={`Open ${m.target || m.title} in the browser`} /> },
    { key: 'target', width: 'minmax(0, 1fr)', cell: m => txt(m.target || m.title, T, true) },
    { key: 'event', width: 'minmax(0, 1.4fr)', from: 380, cell: m => txt(m.lastEvent?.line ?? '', S) },
    { key: 'wheel', width: WHEEL, cell: m => <Wheel tally={tallyFor(m)} /> },
    { key: 'age', width: '28px', from: 300, isEnd: true, cell: m => age(m.lastEvent?.at ?? m.startedAt) },
  ]
  const add: MenuAct = { name: 'Add a monitor', run: () => peek({ kind: PeekKind.NewMonitor, id: '' }) }
  const shown = readShown(r, 'the monitors') ?? (list.length ? null : { kind: ShownKind.Empty, text: 'Nothing is being watched.', act: add })
  return (
    <Frame chrome={chrome} acts={chrome.editing ? [] : [add]} count={r.data ? list.length : undefined} hot={staleHot(r) ?? needsHot(needs)} shown={shown}>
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
  const lookOfTicket = (t: Ticket): Look => {
    const a = agentOf(t)
    if (a) return STATE[a.lane ?? a.state]
    return agentsOn(t).length ? STATE.ended : STATE.idle
  }
  const agentCell = (t: Ticket) => {
    const look = lookOfTicket(t)
    return agentsOn(t).length > 0 && txt(<Marked>{`${look.glyph} ${look.name.toLowerCase()}`}</Marked>, look.color)
  }
  const fresh = list.filter(t => !agentsOn(t).length).length
  const cols: Col<Ticket>[] = [
    { key: 'key', width: '64px', cell: t => txt(t.key, S, true) },
    { key: 'name', width: 'minmax(0, 1fr)', cell: t => name(t.title) },
    { key: 'col', width: '76px', from: 440, cell: t => txt(r.data?.board?.columns.find(c => c.id === t.column)?.name ?? t.column, S) },
    { key: 'g', width: '12px', to: 440, cell: t => glyph(lookOfTicket(t).glyph, lookOfTicket(t).color) },
    { key: 'agent', width: '84px', from: 440, isEnd: true, cell: agentCell },
  ]
  const shown = readShown(r, 'the board') ?? needsJira(r.data) ?? (list.length ? null : empty('No tickets here.'))
  return (
    <Frame chrome={chrome} acts={create && [create]} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(show === TicketsShow.Free ? 0 : fresh, 'free', S)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={t => t.key} label={t => `${t.key} ${t.title}`} open={t => peek({ kind: PeekKind.Ticket, id: t.key })} isOn={t => on(t.key)} />
    </Frame>
  )
}

type DraftRow = DraftList['drafts'][number]

function Drafts({ chrome, peek, peeked }: WidgetProps) {
  const create = useCreateTicket({ chrome, peek, peeked })
  const r = useRead<DraftList>('/v1/tickets/drafts')
  const list = (r.data?.drafts ?? []).filter(d => d.state !== DraftState.Filed)
  const ready = list.filter(d => d.state === DraftState.Ready).length
  const said = (d: DraftRow, word: string) => {
    const open = d.notes.filter(n => !n.answered).length
    return txt(open ? `${open} ${open === 1 ? 'note' : 'notes'}` : word, DRAFT[d.state].color)
  }
  const cols: Col<DraftRow>[] = [
    { key: 'g', width: '12px', cell: d => glyph(DRAFT[d.state].glyph, DRAFT[d.state].color) },
    { key: 'name', width: 'minmax(0, 1fr)', cell: d => name(d.title || d.ask) },
    { key: 'repo', width: '84px', from: 440, cell: d => txt(d.repo.split('/').pop(), S, true) },
    { key: 'status', width: '78px', to: 500, isEnd: true, cell: d => said(d, d.state) },
    { key: 'status', width: '116px', from: 500, isEnd: true, cell: d => said(d, DRAFT[d.state].name) },
    { key: 'age', width: '28px', from: 340, isEnd: true, cell: d => age(d.updatedAt) },
  ]
  const shown = readShown(r, 'your drafts') ?? (list.length ? null : { kind: ShownKind.Empty, text: 'No drafts.', act: create })
  return (
    <Frame chrome={chrome} acts={create && [create]} count={r.data ? list.length : undefined} hot={staleHot(r) ?? hotOf(ready, 'ready', DRAFT.ready.color)} shown={shown}>
      <List px={chrome.px} rows={chrome.rows} items={list} cols={cols} keyOf={d => d.id} label={d => d.title || d.ask} open={d => void go({ screen: Screen.Tickets, tab: 'drafts', id: d.id })} />
    </Frame>
  )
}

type Todo = { id: string; title: string; repo: string; doneAt: number | null }

function TodoBox({ t }: { t: Todo }) {
  const [busy, once] = useOnce()
  return <Check on={busy} label={`Done: ${t.title}`} disabled={busy} onChange={() => void once(() => act('PATCH', `/v1/todos/${enc(t.id)}`, { isDone: true }))} />
}

function TodoList({ chrome }: WidgetProps) {
  const r = useRead<{ todos: Todo[] }>('/v1/todos?done=false')
  const list = (r.data?.todos ?? []).filter(t => !t.doneAt)
  const cols: Col<Todo>[] = [
    { key: 'box', width: '14px', cell: t => <TodoBox t={t} /> },
    { key: 'name', width: 'minmax(0, 1fr)', cell: t => txt(t.title) },
    { key: 'repo', width: '84px', from: 340, cell: t => txt(t.repo, S, true) },
  ]
  const shown = readShown(r, 'your list') ?? (list.length ? null : empty('Nothing on your list.'))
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
        : { kind: ShownKind.Gone, text: 'This agent has ended. Pick another in the ⋯ menu.' }
      : readShown(r, 'the session')
  return (
    <Frame chrome={chrome} hot={staleHot(r) ?? (a?.lane === State.Needs ? { text: STATE.needs.name, color: STATE.needs.color } : null)} shown={shown}>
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
  const r = useRead<{ sessions: DrawnIn[] }>('/v1/diagrams')
  const session = r.data?.sessions.find(s => s.diagrams.length)
  const d = session?.diagrams[session.diagrams.length - 1]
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
  const pipes = useRead<PipeList>('/v1/pipelines')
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
