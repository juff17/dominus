import { list, text as str } from '../../core/coerce.ts'
import { num, rec } from '../../core/json.ts'
import { steadyClock } from '../../core/steady.ts'
import { adfMarkdown } from './adf-markdown.ts'
import { shownFields } from './shown-fields.ts'
import { type Result, type TicketComment, type TicketLink, type TicketText, type Tracker, Why } from './tracker.ts'

export const TEXT_QUERY = 'fields=*all,-comment,-worklog,-attachment&expand=names,schema'
export const COMMENTS_SHOWN = 20
const KEPT_MS = 60_000
const KEPT_MOST = 100

type IconOf = (url: string) => string | undefined

function linkOf(v: unknown, browse: (key: string) => string, icon: IconOf): TicketLink | null {
  const l = rec(v)
  const isInward = !!str(rec(l.inwardIssue).key)
  const issue = rec(isInward ? l.inwardIssue : l.outwardIssue)
  const key = str(issue.key)
  if (!key) return null
  const f = rec(issue.fields)
  const type = rec(l.type)
  return { how: str(isInward ? type.inward : type.outward) || 'linked to', key, type: str(rec(f.issuetype).name).toLowerCase(), typeIcon: icon(str(rec(f.issuetype).iconUrl)), title: str(f.summary), url: browse(key), status: str(rec(f.status).name), isDone: str(rec(rec(f.status).statusCategory).key) === 'done' }
}

const commentOf = (v: unknown): TicketComment => {
  const c = rec(v)
  return { id: str(c.id), by: str(rec(c.author).displayName) || 'Someone', at: Date.parse(str(c.created)) || 0, body: adfMarkdown(c.body) }
}

export function parseText(issue: unknown, comments: unknown, browse: (key: string) => string, icon: IconOf): TicketText {
  const f = rec(rec(issue).fields)
  const said = list(rec(comments).comments).map(commentOf)
  return {
    description: adfMarkdown(f.description),
    components: list(f.components).map(c => str(rec(c).name)).filter(Boolean),
    labels: list(f.labels).map(str).filter(Boolean),
    reporter: str(rec(f.reporter).displayName),
    fields: shownFields(issue),
    links: list(f.issuelinks).map(l => linkOf(l, browse, icon)).filter((l): l is TicketLink => l !== null),
    comments: comments === null ? null : said,
    commentCount: Math.max(said.length, num(rec(comments).total)),
  }
}

export function ticketTexts(tracker: () => Pick<Tracker, 'text'>, now?: () => number): (key: string, updated: string) => Promise<Result<TicketText>> {
  const passed = steadyClock(now)
  const kept = new Map<string, { updated: string; until: number; read: Promise<Result<TicketText>> }>()
  let from: unknown = null
  return (key, updated) => {
    const tr = tracker()
    if (from !== tr) {
      kept.clear()
      from = tr
    }
    const was = kept.get(key)
    if (was && was.updated === updated && passed() < was.until) return was.read
    const entry = { updated, until: passed() + KEPT_MS, read: tr.text(key) }
    kept.delete(key)
    kept.set(key, entry)
    const [oldest] = kept.keys()
    if (kept.size > KEPT_MOST && oldest !== undefined) kept.delete(oldest)
    const drop = () => {
      if (kept.get(key) === entry) kept.delete(key)
    }
    entry.read.then(r => {
      if (r.ok) return
      if (r.why === Why.Limited) entry.until = passed() + (r.retryAfter ?? 30) * 1000
      else drop()
    }, drop)
    return entry.read
  }
}
