import { type Draft, SprintState, type TicketFields } from './draft-model.ts'

const isRawId = (v: string): boolean => /^\d+$/.test(v)

export function typeText(d: Pick<Draft, 'fields' | 'filed'>): string {
  const own = d.fields.type ?? ''
  return d.filed?.type || (isRawId(own) ? '' : own) || '—'
}

export function sprintText(fields: Pick<TicketFields, 'sprints'> | null, id?: string): string {
  if (id === 'backlog') return 'the backlog'
  if (id) return fields?.sprints.find(s => s.id === id)?.name ?? 'the sprint you picked'
  return fields?.sprints.find(s => s.state === SprintState.Active)?.name ?? 'the active sprint'
}
