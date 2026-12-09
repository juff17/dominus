import { isRecord, rec, str } from '../../core/json.ts'

export type Truncated = (pages: number) => void

export async function restPages(fetchPage: (page: number) => Promise<unknown[]>, per: number, most: number, truncated?: Truncated): Promise<unknown[]> {
  const out: unknown[] = []
  for (let page = 1; page <= most; page++) {
    const items = await fetchPage(page)
    out.push(...items)
    if (items.length < per) return out
  }
  truncated?.(most)
  return out
}

export function withPage(path: string, per: number, page: number): string {
  const [base, query = ''] = path.split('?')
  const q = new URLSearchParams(query)
  q.set('per_page', String(per))
  q.set('page', String(page))
  return `${base}?${q}`
}

export type Connection = { nodes?: unknown; pageInfo?: unknown }

export function nextCursor(conn: unknown): string {
  const info = rec(rec(conn).pageInfo)
  return info.hasNextPage === true ? str(info.endCursor) : ''
}

export async function graphqlPages(conn: unknown, more: (after: string) => Promise<unknown>, most: number, truncated?: Truncated): Promise<void> {
  if (!isRecord(conn)) return
  for (let page = 1; ; page++) {
    const after = nextCursor(conn)
    if (!after) return
    if (page >= most) return truncated?.(page)
    const next = rec(await more(after))
    conn.nodes = [...(Array.isArray(conn.nodes) ? conn.nodes : []), ...(Array.isArray(next.nodes) ? next.nodes : [])]
    conn.pageInfo = next.pageInfo
  }
}
