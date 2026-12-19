export type Searched = { key: string; title: string; column: string; type: string; assignee?: { name?: string } }

const UNASSIGNED = 'Unassigned'

export const assigneeOf = (t: Pick<Searched, 'assignee'>): string => t.assignee?.name || UNASSIGNED

export const statusOf = (column: string, columns: readonly { id: string; name: string }[]): string => columns.find(c => c.id === column)?.name ?? column

const isIn = (q: string, texts: readonly string[]): boolean => {
  const ql = q.trim().toLowerCase()
  return !ql || texts.some(s => s.toLowerCase().includes(ql))
}

export const onBoard = (t: Searched, status: string, q: string): boolean => isIn(q, [t.key, t.title, assigneeOf(t), status])

const isKey = (key: string, q: string): boolean => {
  const ql = q.trim().toLowerCase()
  const k = key.toLowerCase()
  return k === ql || k.slice(k.lastIndexOf('-') + 1) === ql
}

export function inPalette<T extends Searched>(tickets: readonly T[], columns: readonly { id: string; name: string }[], q: string): T[] {
  const found = tickets.filter(t => isIn(q, [t.key, t.title, assigneeOf(t), statusOf(t.column, columns), t.type]))
  return [...found.filter(t => isKey(t.key, q)), ...found.filter(t => !isKey(t.key, q))]
}
