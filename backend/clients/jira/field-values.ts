import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'
import { own } from '../../core/own.ts'
import type { FieldSpec } from './tracker.ts'
import { FieldKind } from './field-kind.ts'

const TEAM_TYPE = 'com.atlassian.teams:rm-teams-custom-field-team'
const SPRINT_TYPE = 'com.pyxis.greenhopper.jira:gh-sprint'

export const OWN_INPUT = new Set(['priority', 'components', 'labels'])
export const SET_BY_US = new Set(['summary', 'description', 'issuetype', 'project', 'reporter', 'attachment', 'issuelinks'])

const FIELD_ID = /^(customfield_\d{1,12}|[a-zA-Z]{1,60})$/
export const isCustomId = (id: string): boolean => FIELD_ID.test(id) && !SET_BY_US.has(id) && !OWN_INPUT.has(id)

const BY_TYPE: Readonly<Record<string, FieldKind>> = {
  string: FieldKind.Text,
  number: FieldKind.Number,
  date: FieldKind.Date,
  datetime: FieldKind.Datetime,
  user: FieldKind.Person,
  issuelink: FieldKind.Issue,
  'array of string': FieldKind.Words,
  'array of user': FieldKind.Person,
}

export const isSprint = (schema: unknown): boolean => str(rec(schema).custom) === SPRINT_TYPE

export function fieldKind(id: string, schema: unknown, options: number): FieldKind | undefined {
  if (OWN_INPUT.has(id)) return undefined
  const s = rec(schema)
  const type = str(s.type)
  if (type === 'team' || str(s.custom) === TEAM_TYPE) return FieldKind.Team
  if (options) return FieldKind.Choice
  return own(BY_TYPE, type === 'array' ? `array of ${str(s.items)}` : type)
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
    case FieldKind.Choice:
      return { value: f.multi ? [picked(v)] : picked(v) }
    case FieldKind.Number:
      return Number.isFinite(Number(v)) ? { value: Number(v) } : { err: `${f.name} must be a number` }
    case FieldKind.Date:
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? { value: v } : { err: `${f.name} must be a date, such as 2027-01-15` }
    case FieldKind.Datetime:
      return Number.isNaN(Date.parse(v)) ? { err: `${f.name} must be a date and time, such as 2027-01-15T09:30` } : { value: new Date(v).toISOString().replace('Z', '+0000') }
    case FieldKind.Words:
      return { value: v.split(/[\s,]+/).filter(Boolean) }
    case FieldKind.Issue:
      return { value: { key: v.toUpperCase() } }
    case FieldKind.Person:
    case FieldKind.Team:
    case FieldKind.Text:
    case undefined:
      return { value: v }
  }
}

export function refusedFields(fields: readonly FieldSpec[], err: string, ids: readonly string[]): FieldSpec[] {
  const said = err.toLowerCase()
  return fields.filter(f => ids.includes(f.id) || (f.name.length > 2 && said.includes(f.name.toLowerCase())))
}
