import { list, text as str } from '../../core/coerce.ts'
import { isRecord, rec } from '../../core/json.ts'
import { adfMarkdown } from './adf-markdown.ts'
import { ShownKind, type TicketField } from './ticket-field.ts'

const SYSTEM = new Set(['duedate', 'environment', 'fixVersions', 'resolution', 'security', 'versions'])
const PLAIN = new Set(['string', 'number', 'date', 'datetime'])
const PLUMBING = /^com\.pyxis\.greenhopper\.jira:(gh-epic-|jsw-issue-color)|^com\.atlassian\.jira\.ext\.charting:|^com\.atlassian\.servicedesk:sd-sla-field/

function word(v: unknown, type: string): string {
  if (!isRecord(v)) return PLAIN.has(type) ? str(v).trim() : ''
  const own = str(v.displayName) || str(v.name) || str(v.value) || str(v.title)
  const child = isRecord(v.child) ? word(v.child, type) : ''
  return child ? `${own} / ${child}` : own
}

function kindOf(type: string, value: string): ShownKind {
  if (type === 'user') return ShownKind.Person
  if (type === 'date' || type === 'datetime') return type
  return /^https?:\/\/\S+$/i.test(value) ? ShownKind.Link : ShownKind.Text
}

export function shownFields(issue: unknown): TicketField[] {
  const i = rec(issue)
  const names = rec(i.names)
  const schemas = rec(i.schema)
  return Object.entries(rec(i.fields))
    .flatMap(([id, v]): TicketField[] => {
      const schema = rec(schemas[id])
      const custom = str(schema.custom)
      const type = str(schema.type) === 'array' ? str(schema.items) : str(schema.type)
      if (!(custom || SYSTEM.has(id)) || PLUMBING.test(custom)) return []
      const name = str(names[id]) || id
      const isLong = rec(v).type === 'doc'
      const value = isLong ? adfMarkdown(v).trim() : (Array.isArray(v) ? list(v) : [v]).map(x => word(x, type)).filter(Boolean).join(', ')
      return value ? [{ id, name, kind: isLong ? ShownKind.Long : kindOf(type, value), value }] : []
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}
