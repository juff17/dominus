import { Role } from '../../agents/launch.ts'
import { sandboxed } from '../../agents/sandbox-policy.ts'
import { t } from '../../core/text.ts'
import { type Settings, row } from '../../settings/catalog.ts'
import { type Failure, Refusal, type Ticket, Why } from './tracker.ts'

const rowsOf = (role: Role) => (role === Role.Review ? 'tickets.review' : 'tickets.handoff')
const skillRow = (role: Role) => (role === Role.Review ? 'tickets.review.skill' : 'agents.skill')

export const roleSkill = (role: Role): string => row(skillRow(role)).default

export function roleSettings(v: Settings, role: Role): { model: string; mode: string; effort: string; skill: string; sandbox: boolean } {
  const rows = rowsOf(role)
  const starter = role === Role.Review ? 'ticket-review' : 'ticket-work'
  return { model: v[`${rows}.model`], mode: v[`${rows}.mode`], effort: v[`${rows}.effort`], skill: v[skillRow(role)], sandbox: sandboxed(starter, v) }
}

const NAME_MAX = 80

export function agentName(ticket: Pick<Ticket, 'key' | 'title'>): string {
  const title = ticket.title.replace(/\s+/g, ' ').trim()
  const room = NAME_MAX - ticket.key.length - 2
  const fit = title.length > room ? `${title.slice(0, room - 1).trimEnd()}…` : title
  return `${ticket.key}: ${fit}`
}

export function moveRefused(key: string, column: string, f: Failure): string {
  if (f.refused === Refusal.NoTransition) return t('tickets.notes.noTransition', { key, column })
  if (f.refused === Refusal.NeedsFields) return t('tickets.notes.needsFields', { key, column, fields: (f.fields ?? []).join(', ') })
  if (f.why === Why.Auth) return t('tickets.notes.moveDenied', { key, err: f.err })
  if (f.why === Why.Limited) return t('tickets.notes.moveLimited', { key, secs: f.retryAfter ?? 30 })
  return t('tickets.notes.moveFailed', { key, err: f.err })
}
