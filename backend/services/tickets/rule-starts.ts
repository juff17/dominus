import { errorMessage } from '../../core/log.ts'
import { type Result, bad, ok } from '../../core/result.ts'
import { isJustNow } from '../../core/steady.ts'
import { t } from '../../core/text.ts'
import { Role } from '../../agents/launch.ts'
import { columnOf } from '../../clients/jira/columns.ts'
import type { Board, Result as TrackerResult, Standing, Ticket } from '../../clients/jira/tracker.ts'
import { STARTING_MS, type TicketsModel, agentOf, ticketOf } from './board.ts'
import { type Rule, columnRules } from './rules.ts'
import { type World, log } from './ticket-world.ts'

const KNOWN_CHECK_MS = 1000
export const CALLED_OFF = 'called-off'

type Deps = {
  site: () => string
  standing: (key: string) => Promise<TrackerResult<Standing>>
  track: (work: Promise<unknown>) => Promise<unknown>
  start: (ticket: Ticket, rule: Rule, isWanted: () => Promise<boolean>) => Promise<Result>
}

export function ruleStarts(s: TicketsModel, io: World, d: Deps): { fire: (key: string, column: string) => void } {
  const areAgentsKnown = (): boolean => io.isListed?.() ?? true
  const waiting = new Map<string, string>()
  const inAct = (fields: Record<string, unknown>, run: () => Promise<Result>): void => void d.track(io.act ? io.act('start rule agent', fields, run) : run())

  const rulesOn = (b: Board | null, column: string, board = s.setup.board): Rule[] => columnRules(io.settings().automations, { board, columns: b?.columns ?? [], site: d.site() }, column)

  function notBegun(key: string, column: string): Result {
    waiting.delete(key)
    for (const { role } of rulesOn(s.board, column)) {
      log.warn('rule start given up', { id: key, role, column, why: 'stopping' })
      io.note?.(key, t('tickets.notes.notBegun', { role: t(`tickets.roles.${role}`) }))
    }
    return ok('')
  }

  async function isStillOn(key: string, rule: Rule, at: Board): Promise<boolean> {
    const b = s.board?.id === at.id ? s.board : at
    const to = columnOf(b.columns, rule.column)
    if (!to || !rulesOn(b, to.id, at.id).some(r => r.role === rule.role)) return false
    const moving = s.moving[key]
    if (moving) return moving.to === to.id
    if (ticketOf(b, key)?.column === to.id) return true
    const now = await d.standing(key)
    if (!now.ok) return true
    if (!to.statusIds.includes(now.value.statusId)) return false
    const shown = ticketOf(b, key)
    if (shown) shown.column = to.id
    return true
  }

  async function fireOnceKnown(key: string): Promise<Result> {
    while (!areAgentsKnown() && !io.isStopping?.()) await new Promise<void>(r => io.later(r, KNOWN_CHECK_MS))
    const column = waiting.get(key)
    if (!areAgentsKnown()) return notBegun(key, column ?? '')
    if (column !== undefined) fire(key, column)
    return ok('')
  }

  function fire(key: string, column: string): void {
    const rules = rulesOn(s.board, column)
    if (!areAgentsKnown()) {
      const isWaiting = waiting.has(key)
      if (isWaiting || rules.length) waiting.set(key, column)
      if (!isWaiting && rules.length) inAct({ id: key }, () => fireOnceKnown(key))
      return
    }
    waiting.delete(key)
    if (!rules.length) return
    const listed = io.agents()
    if (listed) s.agents = listed
    for (const rule of rules) {
      const link = s.links[key]?.[rule.role]
      if (agentOf(s, key, rule.role) || (link && isJustNow(link.at, STARTING_MS, io.now()))) {
        log.debug('rule skipped', { id: key, role: rule.role, column, why: 'running' })
        continue
      }
      inAct({ id: key, role: rule.role, column }, () => fireOne(key, rule))
    }
  }

  async function fireOne(key: string, rule: Rule): Promise<Result> {
    const at = s.board
    const ticket = ticketOf(at, key)
    if (!at || !ticket) return bad(t('desktop.api.ticketGone'), 'not-found')
    log.info('rule fired', { id: key, role: rule.role, column: rule.column, ...(rule.role === Role.Review ? { scope: rule.scope } : {}), ...(rule.env ? { env: rule.env } : {}) })
    let r: Result
    try {
      r = await d.start(ticket, rule, () => isStillOn(key, rule, at))
    } catch (err) {
      r = bad(t('tickets.notes.startFailed', { key, err: errorMessage(err) }))
    }
    if (r.isOk || r.code === 'starting') return r
    if (r.code === CALLED_OFF) {
      log.info('rule start called off', { id: key, role: rule.role, column: rule.column })
      return ok('')
    }
    s.failed[key] = { role: rule.role, message: r.message, at: io.now() }
    log.error('rule start failed', { id: key, role: rule.role, column: rule.column, err: r.message })
    return r
  }

  return { fire }
}
