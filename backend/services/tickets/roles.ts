import { t } from '../../core/text.ts'
import { type Failure, Refusal, type Ticket, Why } from '../../clients/jira/tracker.ts'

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
  if (f.isUnsure) return t('tickets.notes.moveUnsure', { key, column, err: f.err })
  if (f.why === Why.Auth) return t('tickets.notes.moveDenied', { key, err: f.err })
  if (f.why === Why.Limited) return t('tickets.notes.moveLimited', { key, secs: f.retryAfter ?? 30 })
  return t('tickets.notes.moveFailed', { key, err: f.err })
}
