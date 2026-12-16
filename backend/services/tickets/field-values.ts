import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'
import type { FieldKind, FieldSpec } from './tracker.ts'

const TEAM_TYPE = 'com.atlassian.teams:rm-teams-custom-field-team'
const SPRINT_TYPE = 'com.pyxis.greenhopper.jira:gh-sprint'

export const OWN_INPUT = new Set(['priority', 'components', 'labels'])
export const SET_BY_US = new Set(['summary', 'description', 'issuetype', 'project', 'reporter', 'attachment', 'issuelinks'])

const FIELD_ID = /^(customfield_\d{1,12}|[a-zA-Z]{1,60})$/
export const isCustomId = (id: string): boolean => FIELD_ID.test(id) && !SET_BY_US.has(id) && !OWN_INPUT.has(id)

const BY_TYPE: Readonly<Record<string, FieldKind>> = {
  string: 'text',
  number: 'number',
  date: 'date',
  datetime: 'datetime',
  user: 'person',
  issuelink: 'issue',
  'array of string': 'words',
  'array of user': 'person',
}

export const isSprint = (schema: unknown): boolean => str(rec(schema).custom) === SPRINT_TYPE

export function fieldKind(id: string, name: string, schema: unknown, options: number): FieldKind | undefined {
  if (OWN_INPUT.has(id)) return undefined
  const s = rec(schema)
  const type = str(s.type)
  if (type === 'team' || str(s.custom) === TEAM_TYPE) return 'team'
  if (options) return id.startsWith('customfield_') && /\bteam\b/i.test(name) ? 'ownTeam' : 'choice'
  return BY_TYPE[type === 'array' ? `array of ${str(s.items)}` : type]
}

const optionOf = (v: unknown) => ({ id: str(rec(v).id), name: str(rec(v).name) || str(rec(v).value) })

export const optionsOf = (allowed: unknown): FieldSpec['options'] =>
  list(allowed).flatMap(v => {
    const parent = optionOf(v)
    const children = list(rec(v).children).map(optionOf)
    return [parent, ...children.map(c => ({ id: c.id && `${parent.id}/${c.id}`, name: c.name && `${parent.name} / ${c.name}` }))].filter(o => o.id && o.name)
  })

const picked = (id: string) => {
  const [parent, child] = id.split('/')
  return child ? { id: parent, child: { id: child } } : { id: parent }
}

export type Filled = { value: unknown } | { err: string }

export function fieldValue(f: FieldSpec, v: string): Filled {
  switch (f.kind) {
    case 'ownTeam':
    case 'choice':
      return { value: f.multi ? [picked(v)] : picked(v) }
    case 'number':
      return Number.isFinite(Number(v)) ? { value: Number(v) } : { err: `${f.name} must be a number` }
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? { value: v } : { err: `${f.name} must be a date, such as 2027-01-15` }
    case 'datetime':
      return Number.isNaN(Date.parse(v)) ? { err: `${f.name} must be a date and time, such as 2027-01-15T09:30` } : { value: new Date(v).toISOString().replace('Z', '+0000') }
    case 'words':
      return { value: v.split(/[\s,]+/).filter(Boolean) }
    case 'issue':
      return { value: { key: v.toUpperCase() } }
    default:
      return { value: v }
  }
}

export function refusedFields(fields: readonly FieldSpec[], err: string, ids: readonly string[]): FieldSpec[] {
  const said = err.toLowerCase()
  return fields.filter(f => ids.includes(f.id) || (f.name.length > 2 && said.includes(f.name.toLowerCase())))
}
