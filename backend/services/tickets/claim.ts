import { errorMessage, type Logger } from '../../core/log.ts'
import { notAssigned, notClaimed, notMoved, notSure, takenBy } from '../../core/prompts/ticket.ts'
import { t } from '../../core/text.ts'
import { ticketOf } from './board.ts'
import { moveRefused } from './roles.ts'
import { type Board, type Column, type Person, Phase, type Result, type Standing, type Ticket, type Tracker, Why, startedColumn } from '../../clients/jira/tracker.ts'

export type ClaimDeps = {
  tracker: () => Tracker
  board: () => Board | null
  moving: Record<string, { from: string; to: string }>
  now: () => number
  saved: () => void
  reread: (key: string) => void
  log: Logger
}

const STALE_MS = 2000

type Claimed = { notes: string[]; left: string }

export function ticketMoves(d: ClaimDeps) {
  async function shift(ticket: Ticket, to: Column, b: Board): Promise<Result<{ status: string }>> {
    const key = ticket.key
    const from = ticket.column
    const fromName = b.columns.find(c => c.id === from)?.name ?? from
    d.moving[key] = { from, to: to.id }
    ticket.column = to.id
    const started = d.now()
    d.log.debug('ticket move start', { id: key, from: fromName, to: to.name })
    let r: Result<{ status: string }>
    try {
      r = await d.tracker().move(key, to.statusIds)
    } catch (err) {
      r = { ok: false, why: Why.Failed, err: errorMessage(err) }
    }
    delete d.moving[key]
    const now = ticketOf(d.board(), key)
    if (r.ok) {
      if (now) now.column = to.id
      d.log.info('ticket moved', { id: key, from: fromName, to: to.name, status: r.value.status, ms: d.now() - started })
      d.saved()
      return r
    }
    if (now) now.column = from
    ticket.column = from
    d.log.error('ticket move failed', { id: key, from: fromName, to: to.name, why: r.why, refused: r.refused, ms: d.now() - started, err: r.err })
    return r
  }

  async function assign(ticket: Ticket, me: Person): Promise<string[]> {
    if (ticket.assignee) return []
    const started = d.now()
    let r: Result<null>
    try {
      r = await d.tracker().assign(ticket.key, me.id)
    } catch (err) {
      r = { ok: false, why: Why.Failed, err: errorMessage(err) }
    }
    if (!r.ok) {
      d.log.warn('ticket not assigned', { id: ticket.key, why: r.why, ms: d.now() - started, err: r.err })
      return [r.isUnsure ? notSure('assigned the ticket to the user', r.err) : notAssigned(r.err)]
    }
    ticket.assignee = me
    d.log.info('ticket assigned', { id: ticket.key, ms: d.now() - started })
    return []
  }

  async function toStarted(ticket: Ticket, b: Board): Promise<string[]> {
    const to = startedColumn(b.columns)
    if (!to) {
      d.log.warn('ticket not moved', { id: ticket.key, why: 'no started column' })
      return [notMoved('the board has no started column')]
    }
    if (d.moving[ticket.key]) return [notMoved('a move on the board was still running')]
    const r = await shift(ticket, to, b)
    if (r.ok) return []
    return [r.isUnsure ? notSure(`moved the ticket to ${to.name}`, r.err) : notMoved(moveRefused(ticket.key, to.name, r))]
  }

  async function standing(key: string): Promise<Result<Standing>> {
    try {
      return await d.tracker().standing(key)
    } catch (err) {
      return { ok: false, why: Why.Failed, err: errorMessage(err) }
    }
  }

  async function claim(ticket: Ticket, me: Person, b: Board): Promise<Claimed> {
    const { key } = ticket
    const isTodo = (column?: string): boolean => b.columns.find(c => c.id === column)?.phase === Phase.Todo
    if (ticket.assignee && !isTodo(ticket.column)) return { notes: [], left: '' }
    const asked = d.now()
    let now = await standing(key)
    if (now.ok && d.now() - asked > STALE_MS) now = await standing(key)
    if (!now.ok) {
      d.log.warn('ticket not claimed', { id: key, why: now.why, err: now.err })
      return { notes: [notClaimed(now.err)], left: t('tickets.notes.unread', { err: now.err }) }
    }
    const { assignee, statusId } = now.value
    const column = d.moving[key] ? ticket.column : b.columns.find(c => c.statusIds.includes(statusId))?.id
    ticket.assignee = assignee
    ticket.column = column ?? ticket.column
    if (assignee && assignee.id !== me.id) {
      d.log.info('ticket not claimed', { id: key, why: 'taken' })
      d.reread(key)
      return { notes: [takenBy], left: t('tickets.notes.taken', { name: assignee.name || t('tickets.notes.someone') }) }
    }
    const notes = await assign(ticket, me)
    if (isTodo(column)) notes.push(...(await toStarted(ticket, b)))
    d.reread(key)
    return { notes, left: '' }
  }

  return { shift, claim, standing }
}
