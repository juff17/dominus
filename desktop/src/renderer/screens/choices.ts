import { optionFor } from '../../../../backend/services/tickets/options.ts'
import type { Draft, FieldSpec, TicketFields } from './draft-model.ts'

export type Option = { value: string; label: string }
type Value = { id: string; name: string }

const UNKNOWN = 'Unknown value'

const nameOf = (values: readonly Value[], id: string): string => values.find(v => v.id === id)?.name ?? `${UNKNOWN} (${id.slice(0, 8)})`

const named = (values: readonly Value[], chosen: string): Option[] => [
  ...values.map(v => ({ value: v.id, label: v.name })),
  ...(chosen && chosen !== 'none' && !values.some(v => v.id === chosen) ? [{ value: chosen, label: nameOf(values, chosen) }] : []),
]

export const defaultFor = (fields: Pick<TicketFields, 'types' | 'defaults'>, f: FieldSpec): string => optionFor(fields.types, f, fields.defaults[f.id] ?? '')

export function splitFields(all: readonly FieldSpec[], d: Pick<Draft, 'fields' | 'refused'>): { main: FieldSpec[]; extra: FieldSpec[] } {
  const isMain = (f: FieldSpec) => !f.isExtra || !!d.fields.custom?.[f.id] || !!d.refused?.fields?.includes(f.id)
  return { main: all.filter(isMain), extra: all.filter(f => !isMain(f)) }
}

export function draftOptions(fields: Pick<TicketFields, 'types' | 'teams' | 'defaults'>, f: FieldSpec, chosen: string): Option[] {
  const values = f.kind === 'team' ? fields.teams : f.options
  const byDefault = defaultFor(fields, f)
  const first = byDefault ? `${nameOf(values, byDefault)} (from Settings)` : f.required ? 'Pick one…' : 'None'
  return [{ value: '', label: first }, ...((byDefault && !f.required) || chosen === 'none' ? [{ value: 'none', label: 'None' }] : []), ...named(values, chosen)]
}

export function settingOptions(values: readonly Value[] | null, isReading: boolean, none: string, chosen: string): Option[] {
  if (!values && isReading && chosen) return [{ value: chosen, label: 'Reading from Jira…' }]
  return [{ value: '', label: none }, ...named(values ?? [], chosen)]
}

export function ownTeamField(fields: Pick<TicketFields, 'types'> | null): FieldSpec | undefined {
  const all = fields?.types.flatMap(t => t.fields).filter(f => f.kind === 'ownTeam') ?? []
  return all.find(f => f.required) ?? all[0]
}

export const ownTeamValues = (f: FieldSpec | undefined): Value[] | null => f?.options.map(o => ({ id: `${f.id}=${o.id}`, name: o.name })) ?? null

export function teamsNote(fields: Pick<TicketFields, 'types' | 'teams' | 'teamsErr'> | null, why: string): string {
  if (why) return `Can't list the teams: ${why}`
  if (!fields) return ''
  if (fields.teamsErr) return `Can't list the teams: ${fields.teamsErr}`
  if (!fields.types.some(t => t.fields.some(f => f.kind === 'team'))) return "This project's tickets have no Team field."
  return fields.teams.length ? '' : 'No ticket in this project has a team yet. Set one on a ticket in Jira to see it here.'
}

export function ownTeamNote(fields: Pick<TicketFields, 'types'> | null, why: string): string {
  if (why) return `Can't list the teams: ${why}`
  if (!fields) return ''
  const f = ownTeamField(fields)
  return f ? `Fills ${f.name}${f.required ? ', which Jira requires' : ''}.` : "This project has no team field of its own."
}
