import { type SettledApproval, eventKey } from './approval-history-model.ts'

type Page = { approvals: readonly SettledApproval[]; total: number }
export type Pages = { q: string; rows: ReadonlyMap<string, SettledApproval>; total: number; end: string; isEnd: boolean }

const keyed = (page: Page): [string, SettledApproval][] => page.approvals.map(e => [eventKey(e), e])
const endOf = (page: Page, limit: number): string => page.approvals.slice(0, limit).map(eventKey).at(-1) ?? ''

export function firstPage(was: Pages | null, q: string, page: Page, limit: number): Pages {
  const rows = new Map(keyed(page))
  const isNext = was?.q === q && page.total >= was.total && page.approvals.slice(0, limit).some(e => was.rows.has(eventKey(e)))
  if (isNext) return { ...was, rows: new Map([...was.rows, ...rows]), total: page.total }
  return { q, rows, total: page.total, end: endOf(page, limit), isEnd: rows.size >= page.total }
}

export function olderPage(was: Pages, page: Page, limit: number): Pages {
  const rows = new Map([...was.rows, ...keyed(page)])
  const end = endOf(page, limit)
  return { ...was, rows, total: page.total, end, isEnd: rows.size >= page.total || !end || end === was.end }
}
