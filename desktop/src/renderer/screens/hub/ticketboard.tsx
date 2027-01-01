import { memo } from 'preact/compat'
import { useMemo } from 'preact/hooks'
import { TicketBoardShow } from '../../../../../backend/services/workspace/hub/layout.ts'
import { Ink, Pill } from '../../parts.tsx'
import { useSameList } from '../../samelist.ts'
import { STATE, Tone } from '../../states.ts'
import { Screen, State, go, useLive } from '../../api.ts'
import { actOn, useGotCurrent } from '../../endpoints.ts'
import { couldntRead } from '../../read-names.ts'
import { useBoardRefresh } from '../board-refresh.ts'
import { Phase, ROLE_NAME } from '../ticket-model.ts'
import { useTicketMoves } from '../ticket-moves.ts'
import { epicColors } from '../epic-colors.ts'
import { Epic, TicketTop } from '../ticket-marks.tsx'
import { useStatusLine } from '../ticket-pr.tsx'
import { failedWhy } from '../ticket-sheet.tsx'
import type { Ticket, Tickets as TicketView } from '../../../../../backend/services/tickets/api.ts'
import { FetchState, Lane, type TicketCardProps, inColumn, leadOf } from '../tickets.tsx'
import { Frame, type Hot, type MenuAct, type Shown, ShownKind, readShown, staleHot, useRead } from './frame.tsx'
import { PeekKind, type WidgetProps, isOn, optionOf } from './peek.ts'
import { Marked } from '../../icons.tsx'

export const needsJira = (v: TicketView | null): Shown | null => (v && !v.board && v.missing.length ? { kind: ShownKind.Setup, text: 'Connect Jira to see your board.', act: { name: 'Open Settings › Jira', run: () => void go({ screen: Screen.Settings, id: 'jira' }) } } : null)

export function useCreateTicket({ chrome, peek }: WidgetProps): MenuAct | undefined {
  const { data } = useGotCurrent('GET /v1/tickets')
  return data?.board && !chrome.editing ? { name: 'Create ticket', run: () => peek({ kind: PeekKind.NewTicket, id: '' }) } : undefined
}

const LANES: readonly [Lane, string][] = [
  [Lane.Unassigned, 'Unassigned'],
  [Lane.Mine, 'Mine'],
]

function boardShown(v: TicketView | null): Shown | null {
  if (!v || v.board) return null
  if (v.fetch.state !== FetchState.Failed) return { kind: ShownKind.Loading }
  return { kind: ShownKind.Error, text: couldntRead('the board', v.fetch.err ?? v.fetch.why ?? 'Jira didn’t answer'), act: { name: 'Try again', run: () => void actOn('POST /v1/tickets/refresh') } }
}

const NONE: readonly Ticket[] = []
const BoardTicket = memo(({ t, role, agent, isOn, isMoving, cardProps, color, peek }: TicketCardProps & Pick<WidgetProps, 'peek'>) => {
  const line = useStatusLine(t, role, agent)
  const refused = t.startFailed && !t.agents[t.startFailed.role] ? `${STATE.failed.glyph} ${ROLE_NAME[t.startFailed.role]} didn’t start: ${failedWhy(t)}` : ''
  const status = isMoving ? 'moving in Jira…' : refused || line.text
  return (
    <button type="button" class={`card lifted small hw-ticket${isOn ? ' sel' : ''}`} data-tone={agent?.state === State.Needs ? Tone.Warn : undefined} data-ticket={t.key} data-moving={isMoving || undefined} {...cardProps(t)} onClick={() => peek({ kind: PeekKind.Ticket, id: t.key })}>
      <span class="hw-ticket-top">
        <TicketTop t={t} />
      </span>
      <span class="clamp2 hw-name" title={t.title}>
        {t.title}
      </span>
      <Epic name={t.parent} color={color} />
      {status && (
        <Ink class="ellipsis hw-aside" title={status} tone={isMoving ? Tone.Quiet : refused ? Tone.Danger : line.tone}>
          <Marked>{status}</Marked>
        </Ink>
      )}
    </button>
  )
})

export function TicketBoard({ chrome, peek, peeked }: WidgetProps) {
  const create = useCreateTicket({ chrome, peek, peeked })
  const { snapshot } = useLive()
  const r = useRead(useGotCurrent('GET /v1/tickets'))
  useBoardRefresh(!!r.data?.board, r.data?.fetchedAt ?? 0)
  const { columnOf, isMoving, isOver, cardProps, columnProps } = useTicketMoves<Lane>()
  const show = optionOf(chrome)
  const lanes = LANES.filter(([lane]) => show === TicketBoardShow.All || show === lane)
  const columns = r.data?.board?.columns ?? []
  const all = useSameList(r.data?.tickets ?? NONE, t => t.key)
  const colors = useMemo(() => epicColors(all), [all])
  const tickets = all.filter(t => lanes.some(([lane]) => lane === t.lane))
  const on = isOn(peeked, PeekKind.Ticket)
  const agentOf = (id: string | null) => (id ? snapshot?.agents.find(a => a.id === id) : undefined)
  const failed: Hot | null = r.data?.board && r.data.fetch.state === FetchState.Failed ? { text: 'Jira didn’t answer', tone: Tone.Warn } : null
  const shown = readShown(r, 'the board') ?? needsJira(r.data) ?? boardShown(r.data)
  return (
    <Frame chrome={chrome} acts={create && [create]} count={r.data?.board ? tickets.length : undefined} hot={staleHot(r) ?? failed} shown={shown}>
      <div class="hw-tickets" style={{ gridTemplateColumns: `repeat(${columns.length || 1}, minmax(112px, 1fr))`, gridTemplateRows: `auto ${lanes.map(() => (lanes.length > 1 ? 'auto minmax(min-content, 1fr)' : 'minmax(min-content, 1fr)')).join(' ')}` }}>
        {columns.map(c => (
          <h3 key={c.id}>
            <span class="ellipsis">{c.name}</span>
            <Pill>{tickets.filter(t => inColumn(columnOf(t), c)).length}</Pill>
          </h3>
        ))}
        {lanes.map(([lane, name]) => {
          const rows = tickets.filter(t => t.lane === lane)
          return (
            <section key={lane} aria-label={name} class="unboxed">
              {lanes.length > 1 && (
                <h4 class="side-label">
                  {name} <Pill>{rows.length}</Pill>
                </h4>
              )}
              {columns.map(c => {
                const cards = rows.filter(t => inColumn(columnOf(t), c))
                const isFolded = c.phase === Phase.Done && !r.data?.showDone
                return (
                  <section key={c.id} aria-label={`${name}: ${c.name}`} data-column={c.id} class="lane small" data-over={isOver(lane, c.id) || undefined} {...columnProps(lane, c.id)}>
                    {isFolded ? cards.length > 0 && <span class="sub hw-aside">{cards.length} done</span> : cards.map(t => {
                      const [role, agent] = leadOf(t, agentOf) ?? []
                      return <BoardTicket key={t.key} t={t} role={role} agent={agent} isOn={on(t.key)} isMoving={isMoving(t)} cardProps={cardProps} color={colors.get(t.parent ?? '')} peek={peek} />
                    })}
                  </section>
                )
              })}
            </section>
          )
        })}
      </div>
    </Frame>
  )
}
