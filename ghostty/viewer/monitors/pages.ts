// Following a forge's pages, for PRs' and pipelines' calls. A REST list
// comes `per` items a page and ends at the first short page; GraphQL says
// whether there's more (pageInfo). Either stops at a cap, so a project with
// thousands of jobs can't turn one refresh into hundreds of calls, and says
// so through `truncated` for the caller to log at debug.

import { isRecord, rec, str } from '../../core/json.ts'

export type Truncated = (pages: number) => void

// page counts from 1, as GitLab's and GitHub's `page` parameter does.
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

// `path` with `per_page` and `page` set, keeping its other parameters.
export function withPage(path: string, per: number, page: number): string {
  const [base, query = ''] = path.split('?')
  const q = new URLSearchParams(query)
  q.set('per_page', String(per))
  q.set('page', String(page))
  return `${base}?${q}`
}

export type Connection = { nodes?: unknown; pageInfo?: unknown }

// The cursor to ask for the next page with, or '' when there is none.
export function nextCursor(conn: unknown): string {
  const info = rec(rec(conn).pageInfo)
  return info.hasNextPage === true ? str(info.endCursor) : ''
}

// Adds the pages after `conn`'s first to it, in place, through `more`
// (which answers the connection at that cursor), up to `most` pages in all.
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
