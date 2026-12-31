import { optionFor } from '../../../../backend/clients/jira/options.ts'
import { type Draft, FieldKind, type FieldSpec, type TicketFields } from './draft-model.ts'

export const among = <T extends string>(all: readonly T[], one: string): T | undefined => all.find(x => x === one)

export type Option = { value: string; label: string }
type Value = { id: string; name: string }

const UNKNOWN = 'Unknown value'

const nameOf = (values: readonly Value[], id: string): string => values.find(v => v.id === id)?.name ?? `${UNKNOWN} (${id.slice(0, 8)})`

const named = (values: readonly Value[], chosen: string): Option[] => [
  ...values.map(v => ({ value: v.id, label: v.name })),
  ...(chosen && chosen !== 'none' && !values.some(v => v.id === chosen) ? [{ value: chosen, label: nameOf(values, chosen) }] : []),
]

export const defaultFor = (fields: Pick<TicketFields, 'types' | 'defaults'>, f: FieldSpec): string => optionFor(fields.types, f, fields.defaults[f.id] ?? '')

export function splitFields(all: readonly FieldSpec[], d: Pick<Draft, 'fields' | 'refused'>, defaults: Record<string, string>): { main: FieldSpec[]; extra: FieldSpec[] } {
  const isMain = (f: FieldSpec) => !f.isExtra || !!defaults[f.id] || !!d.fields.custom?.[f.id] || !!d.refused?.fields?.includes(f.id)
  return { main: all.filter(isMain), extra: all.filter(f => !isMain(f)) }
}

export function draftOptions(fields: Pick<TicketFields, 'types' | 'teams' | 'defaults'>, f: FieldSpec, chosen: string): Option[] {
  const values = f.kind === FieldKind.Team ? fields.teams : f.options
  const byDefault = defaultFor(fields, f)
  const first = byDefault ? `${nameOf(values, byDefault)} (from Settings)` : f.required ? 'Pick one…' : 'None'
  return [{ value: '', label: first }, ...((byDefault && !f.required) || chosen === 'none' ? [{ value: 'none', label: 'None' }] : []), ...named(values, chosen)]
}

export function settingOptions(values: readonly Value[] | null, isReading: boolean, none: string, chosen: string): Option[] {
  if (!values && isReading && chosen) return [{ value: chosen, label: 'Reading the list…' }]
  return [{ value: '', label: none }, ...named(values ?? [], chosen)]
}

export function teamsNote(fields: Pick<TicketFields, 'types' | 'teams' | 'teamsErr'> | null, why: string): string {
  if (why) return `Couldn’t list the teams: ${why}`
  if (!fields) return ''
  if (fields.teamsErr) return `Couldn’t list the teams: ${fields.teamsErr}`
  if (!fields.types.some(t => t.fields.some(f => f.kind === FieldKind.Team))) return 'This project’s tickets have no Team field.'
  return fields.teams.length ? '' : 'No ticket in this project has a team yet. Set one on a ticket in Jira to see it here.'
}

type DefaultRow = { id: string; name: string; value: string; options: Value[] }

export function defaultRows(types: TicketFields['types'], saved: readonly string[], added: readonly string[]): { rows: DefaultRow[]; rest: Value[] } {
  const lists = types.flatMap(t => t.fields).filter(f => f.kind === FieldKind.Choice)
  const chosen = new Map(saved.map(s => s.split('=') as [string, string]))
  const ids = [...new Set([...lists.map(f => f.id), ...chosen.keys()])]
  const all = ids.map(id => {
    const same = lists.filter(f => f.id === id)
    const every = same.flatMap(f => f.options)
    const options = every.filter((o, i) => every.findIndex(x => x.name === o.name) === i)
    const value = chosen.get(id) ?? ''
    const name = every.find(o => o.id === value)?.name
    return { id, name: same[0]?.name ?? id, value: options.find(o => o.name === name)?.id ?? value, options, isShown: same.some(f => f.required) || !!value || added.includes(id) }
  })
  return { rows: all.filter(r => r.isShown).map(({ isShown, ...r }) => r), rest: all.filter(r => !r.isShown).map(r => ({ id: r.id, name: r.name })) }
}

export const withDefault = (saved: readonly string[], id: string, value: string): string[] => [...saved.filter(s => !s.startsWith(`${id}=`)), ...(value ? [`${id}=${value}`] : [])]
