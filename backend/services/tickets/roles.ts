import { Role } from '../../agents/launch.ts'
import { sandboxed } from '../../agents/sandbox-policy.ts'
import { t } from '../../core/text.ts'
import { type Settings, row } from '../../settings/catalog.ts'
import type { Failure, Ticket } from './tracker.ts'

const rowsOf = (role: Role) => (role === Role.Review ? 'tickets.review' : role === Role.Test ? 'tickets.test' : 'tickets.handoff')

export const roleSkill = (role: Role): string => row(`${rowsOf(role)}.skill`).default

export function roleSettings(v: Settings, role: Role): { model: string; mode: string; effort: string; skill: string; sandbox: boolean } {
  const rows = rowsOf(role)
  const starter = role === Role.Review ? 'ticket-review' : role === Role.Test ? 'ticket-test' : 'ticket-work'
  return { model: v[`${rows}.model`], mode: v[`${rows}.mode`], effort: v[`${rows}.effort`], skill: v[`${rows}.skill`], sandbox: sandboxed(starter, v) }
}

const NAME_MAX = 80

export function agentName(ticket: Pick<Ticket, 'key' | 'title'>, role: Role): string {
  const title = ticket.title.replace(/\s+/g, ' ').trim()
  const tag = role === Role.Work ? '' : ` (${t(`tickets.roles.${role}`)})`
  const room = NAME_MAX - ticket.key.length - 2 - tag.length
  const fit = title.length > room ? `${title.slice(0, room - 1).trimEnd()}…` : title
  return `${ticket.key}: ${fit}${tag}`
}

export function moveRefused(key: string, column: string, f: Failure): string {
  if (f.refused === 'no-transition') return t('tickets.notes.noTransition', { key, column })
  if (f.refused === 'needs-fields') return t('tickets.notes.needsFields', { key, column, fields: (f.fields ?? []).join(', ') })
  if (f.why === 'auth') return t('tickets.notes.moveDenied', { key, err: f.err })
  if (f.why === 'limited') return t('tickets.notes.moveLimited', { key, secs: f.retryAfter ?? 30 })
  return t('tickets.notes.moveFailed', { key, err: f.err })
}
