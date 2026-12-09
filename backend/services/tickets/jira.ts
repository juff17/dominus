// The one Jira client: the board's reads, the moves you make by dragging a
// card, and the call and gateway lookup that dominusd's approved comments
// (services/proposals/jira.ts) post through. Agents make their two writes to
// a ticket (assign, one move) through the Atlassian MCP.
//
// A scoped token works only through the api.atlassian.com gateway, which
// needs the site's cloud id; a classic one works on the site itself. Every
// value the token touches stays in this module: it goes in a header and is
// never logged, thrown or returned.

import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'
import { errorMessage, type Logger } from '../../core/log.ts'
import type { Board, BoardChoice, Column, Failure, Person, Phase, Sprint, Ticket, Tracker, Why } from './tracker.ts'

// Holds the token: never logged, never spread into a log's fields.
export type JiraLogin = { site: string; email: string; token: string; kind: 'scoped' | 'classic' }

export type JiraConfig = JiraLogin & {
  // '' until tenant_info is asked once.
  cloudId: string
  boardId: string
  // A Team field UUID, for a board several teams share; '' for none.
  teamId: string
}

// The part of fetch this uses, so tests pass their own.
export type FetchLike = (
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: Uint8Array | string; redirect?: 'manual'; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; headers?: { get(name: string): string | null }; text(): Promise<string> }>

export type JiraOptions = {
  config: JiraConfig
  fetch: FetchLike
  log: Pick<Logger, 'debug' | 'info' | 'warn'>
  timeoutMs?: number
  now?: () => number
  // How long the board's columns and sprint are kept before asking again.
  metaMs?: number
  // Called once tenant_info has answered, so the cloud id can be saved.
  onCloudId?: (id: string) => void
}

// A Jira call that failed. The message is safe to show and log: it names
// the path, never the query or the token.
export class JiraFailed extends Error {
  readonly why: Why
  readonly status?: number
  readonly retryAfter?: number
  constructor(why: Why, message: string, status?: number, retryAfter?: number) {
    super(message)
    this.why = why
    this.status = status
    this.retryAfter = retryAfter
  }
}

const fail = (e: unknown): Failure =>
  e instanceof JiraFailed
    ? { ok: false, why: e.why, err: e.message, status: e.status, retryAfter: e.retryAfter }
    : { ok: false, why: 'failed', err: errorMessage(e) }

// ------------------------------------------------------------ calls

const basic = (c: JiraLogin): string => `Basic ${Buffer.from(`${c.email}:${c.token}`).toString('base64')}`

export type CallOptions = { method?: string; body?: Uint8Array | string; headers?: Record<string, string>; auth?: boolean; timeoutMs?: number }

// Why a fetch got no answer, without anything of the request in it.
function whyNoAnswer(e: unknown, ms: number): string {
  if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) return `timed out after ${Math.round(ms / 1000)} s`
  const cause = e instanceof Error ? (e as Error & { cause?: unknown }).cause : undefined
  return errorMessage(cause ?? e)
}

// What Jira said about a refused call: its errorMessages and each field's
// error, one line and short. It's Jira's own text about the issue, never
// anything of the request.
export function jiraSays(text: string): string {
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch {
    return ''
  }
  const r = rec(v)
  const said = [...list(r.errorMessages).map(str), ...Object.values(rec(r.errors)).map(str)].filter(Boolean)
  return said.join('; ').replace(/\s+/g, ' ').trim().slice(0, 200)
}

// One call, its JSON answer (null for an empty one). A redirect is a failure
// (redirect: 'manual'): following it would send the token on to wherever it
// points (an SSO host, plain http), and turn a POST into a GET that posts
// nothing yet reads as done.
export async function jiraCall(fetch: FetchLike, c: JiraLogin, url: string, { method = 'GET', body, headers = {}, auth = true, timeoutMs = 10000 }: CallOptions = {}): Promise<unknown> {
  const path = new URL(url).pathname
  const all: Record<string, string> = { Accept: 'application/json', ...headers, ...(auth ? { Authorization: basic(c) } : {}) }
  let r: Awaited<ReturnType<FetchLike>>
  let text: string
  try {
    r = await fetch(url, { method, headers: all, ...(body !== undefined ? { body } : {}), redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    // Jira's reason, when it gave one: a refused move says which rule refused it.
    const said = async () => {
      const why = jiraSays(await r.text().catch(() => ''))
      return why ? `: ${why}` : ''
    }
    if (r.status === 401 || r.status === 403) throw new JiraFailed('auth', `HTTP ${r.status} on ${path}${await said()}`, r.status)
    if (r.status === 429) {
      const after = Number(r.headers?.get('Retry-After'))
      throw new JiraFailed('limited', 'HTTP 429', 429, Number.isFinite(after) && after > 0 ? after : 30)
    }
    if (!r.ok) throw new JiraFailed('failed', `HTTP ${r.status} on ${path}${await said()}`, r.status)
    text = await r.text()
  } catch (e) {
    if (e instanceof JiraFailed) throw e
    throw new JiraFailed('failed', `Jira didn't answer on ${path}: ${whyNoAnswer(e, timeoutMs)}`)
  }
  try {
    return text ? JSON.parse(text) : null
  } catch {
    throw new JiraFailed('failed', `Not JSON from ${path}`, r.status)
  }
}

// The gateway's root for a scoped token, from the site's tenant_info.
export async function cloudBase(fetch: FetchLike, c: JiraLogin, timeoutMs?: number): Promise<{ base: string; cloudId: string }> {
  const info = rec(await jiraCall(fetch, c, `${trimSite(c.site)}/_edge/tenant_info`, { auth: false, timeoutMs }))
  const id = str(info.cloudId)
  if (!id || !/^[A-Za-z0-9-]+$/.test(id)) throw new JiraFailed('failed', `No cloud id from ${trimSite(c.site)}/_edge/tenant_info`)
  return { base: `https://api.atlassian.com/ex/jira/${id}`, cloudId: id }
}

export const trimSite = (site: string): string => site.trim().replace(/\/+$/, '')
export const browseUrl = (site: string, key: string): string => `${trimSite(site)}/browse/${encodeURIComponent(key)}`

// Jira's three status categories, as Tickets' phases.
const PHASE: Record<string, Phase> = { new: 'todo', indeterminate: 'doing', done: 'done' }

// A column's phase from its statuses' categories; with none known, from
// where it sits (first is to do, last is done).
export function columnPhase(categories: string[], index: number, count: number): { phase: Phase; started: boolean } {
  const known = categories.filter(c => c in PHASE)
  if (known.length) {
    const all = (c: string) => known.every(k => k === c)
    const phase: Phase = all('new') ? 'todo' : all('done') ? 'done' : 'doing'
    return { phase, started: known.length === categories.length && all('indeterminate') }
  }
  const phase: Phase = index === 0 ? 'todo' : index === count - 1 ? 'done' : 'doing'
  return { phase, started: false }
}

export type BoardMeta = { name: string; columns: Column[]; pointsField: string }

// The board's configuration and every status's category, as columns.
export function parseMeta(config: unknown, statuses: unknown): BoardMeta {
  const cat = new Map<string, string>()
  for (const s of list(statuses)) cat.set(str(rec(s).id), str(rec(rec(s).statusCategory).key))
  const cols = list(rec(rec(config).columnConfig).columns)
  const columns = cols.map((c, i): Column => {
    const statusIds = list(rec(c).statuses).map(s => str(rec(s).id)).filter(Boolean)
    const { phase, started } = columnPhase(
      statusIds.map(id => cat.get(id) ?? ''),
      i,
      cols.length,
    )
    return { id: String(i), name: str(rec(c).name) || '?', phase, statusIds, started }
  })
  return { name: str(rec(config).name), columns, pointsField: str(rec(rec(rec(config).estimation).field).fieldId) }
}

const sprintOf = (s: unknown): Sprint => ({
  id: str(rec(s).id),
  name: str(rec(s).name),
  ends: str(rec(s).endDate) || undefined,
  starts: str(rec(s).startDate) || undefined,
})

// The newest active sprint, the names of any others running beside it, and
// the next planned one.
export function pickSprint(values: unknown): { sprint: Sprint | null; others: string[]; next?: Sprint } {
  const all = list(values).map(s => ({ s: sprintOf(s), state: str(rec(s).state) }))
  const active = all
    .filter(x => x.state === 'active')
    .map(x => x.s)
    .sort((a, b) => (b.starts ?? '').localeCompare(a.starts ?? ''))
  const future = all
    .filter(x => x.state === 'future')
    .map(x => x.s)
    .sort((a, b) => (a.starts ?? '9').localeCompare(b.starts ?? '9'))
  return { sprint: active[0] ?? null, others: active.slice(1).map(s => s.name), next: future[0] }
}

export function parseTicket(issue: unknown, site: string, columns: readonly Column[], pointsField: string): Ticket | null {
  const i = rec(issue)
  const f = rec(i.fields)
  const key = str(i.key)
  const statusId = str(rec(f.status).id)
  const column = columns.find(c => c.statusIds.includes(statusId))
  // A status in no column is hidden on Jira's board, so here too.
  if (!key || !column) return null
  const a = rec(f.assignee)
  const points = pointsField ? f[pointsField] : undefined
  return {
    key,
    title: str(f.summary),
    url: browseUrl(site, key),
    column: column.id,
    type: str(rec(f.issuetype).name).toLowerCase(),
    priority: str(rec(f.priority).name) || undefined,
    points: typeof points === 'number' ? points : undefined,
    parent: str(rec(rec(f.parent).fields).summary) || undefined,
    assignee: str(a.accountId) ? { id: str(a.accountId), name: str(a.displayName) } : undefined,
    updated: str(f.updated),
  }
}

// A description in Atlassian Document Format as plain text: each block on a
// line of its own, a mention or link as the text it shows.
const BLOCKS = new Set(['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'tableRow', 'rule'])
export function adfText(node: unknown): string {
  if (typeof node === 'string') return node.trim()
  const out: string[] = []
  const walk = (n: unknown): void => {
    const r = rec(n)
    const type = str(r.type)
    if (type === 'text') out.push(str(r.text))
    else if (type === 'hardBreak') out.push('\n')
    else if (type === 'mention' || type === 'emoji') out.push(str(rec(r.attrs).text))
    else if (type === 'inlineCard' || type === 'blockCard') out.push(str(rec(r.attrs).url))
    for (const c of list(r.content)) walk(c)
    if (BLOCKS.has(type)) out.push('\n')
  }
  walk(node)
  return out.join('').replace(/\n{3,}/g, '\n\n').trim()
}

// The scout reads the description, so a long one is cut rather than sent whole.
export const DESCRIPTION_MAX = 6000

// The fields a transition's screen needs filled in that have no default: a
// drag has nowhere to ask for them.
function fieldsNeeded(transition: Record<string, unknown>): string[] {
  return Object.entries(rec(transition.fields)).flatMap(([id, f]) => (rec(f).required === true && rec(f).hasDefaultValue !== true ? [str(rec(f).name) || id] : []))
}

export const ISSUE_FIELDS = ['summary', 'status', 'assignee', 'priority', 'issuetype', 'updated', 'parent']

export function sprintJql(teamId: string): string {
  const who = '(assignee is EMPTY OR assignee = currentUser())'
  return teamId ? `${who} AND "Team[Team]" = ${teamId}` : who
}

export function jiraClient({ config, fetch, log, timeoutMs = 10000, now = Date.now, metaMs = 15 * 60 * 1000, onCloudId }: JiraOptions): Tracker & {
  base(): Promise<string>
} {
  const site = trimSite(config.site)
  let cloudId = config.cloudId
  // Shared by calls made at once; a failed one is asked again next time.
  let me: Promise<Person> | null = null
  let meta: { at: number; value: BoardMeta & ReturnType<typeof pickSprint> } | null = null
  // Each ticket's issue id from the reads so far. reconcileIssues takes ids
  // only, and one key there makes Jira answer the whole read with a 400.
  const ids = new Map<string, string>()

  const call = (url: string, auth = true): Promise<unknown> => jiraCall(fetch, config, url, { auth, timeoutMs })

  // Calls made at once share the one tenant_info lookup; a failed one is
  // asked again next time.
  let asking: Promise<string> | null = null
  async function base(): Promise<string> {
    if (config.kind === 'classic') return site
    if (!cloudId) {
      asking ??= cloudBase(fetch, config, timeoutMs).then(({ cloudId: id }) => {
        cloudId = id
        onCloudId?.(id)
        return id
      })
      try {
        await asking
      } finally {
        asking = null
      }
    }
    return `https://api.atlassian.com/ex/jira/${cloudId}`
  }

  const missing = (): Failure | null => {
    const gone = [!site && 'JIRA_SITE', !config.email && 'JIRA_EMAIL', !config.token && 'JIRA_API_TOKEN'].filter(Boolean)
    return gone.length ? { ok: false, why: 'missing', err: gone.join(', ') } : null
  }

  function whoami(): Promise<Person> {
    me ??= base()
      .then(b => call(`${b}/rest/api/3/myself`))
      .then(v => ({ id: str(rec(v).accountId), name: str(rec(v).displayName) }))
    me.catch(() => {
      me = null
    })
    return me
  }

  async function boardMeta(fresh: boolean) {
    if (!fresh && meta && now() - meta.at < metaMs) return meta.value
    const b = await base()
    const id = encodeURIComponent(config.boardId)
    const [conf, statuses, sprints] = await Promise.all([
      call(`${b}/rest/agile/1.0/board/${id}/configuration`),
      // Without categories a column's phase falls back to where it sits.
      call(`${b}/rest/api/3/status`).catch((e: unknown) => {
        log.debug('statuses not fetched', { err: errorMessage(e) })
        return []
      }),
      // Jira answers 400 for a Kanban board, which has no sprints: it reads
      // as a board with no active sprint, not a failure.
      call(`${b}/rest/agile/1.0/board/${id}/sprint?state=active,future&maxResults=50`).catch((e: unknown) => {
        if (!(e instanceof JiraFailed && e.status === 400)) throw e
        log.debug('board has no sprints', { id: config.boardId })
        return { values: [] }
      }),
    ])
    const value = { ...parseMeta(conf, statuses), ...pickSprint(rec(sprints).values) }
    meta = { at: now(), value }
    return value
  }

  // The sprint's issues, keeping each one's id for a later reconcile.
  async function sprintIssues(sprintId: string, fields: string[], keys: string[]): Promise<unknown[]> {
    const out = await readSprint(sprintId, fields, reconcileIds(keys))
    for (const i of out) {
      const key = str(rec(i).key)
      const id = str(rec(i).id)
      if (key && id) ids.set(key, id)
    }
    return out
  }

  // A key not read yet is left out: the read it would have spoiled still runs.
  function reconcileIds(keys: string[]): string[] {
    const unknown = keys.filter(k => !ids.has(k))
    if (unknown.length) log.debug('reconcile skipped', { keys: unknown })
    return keys.flatMap(k => ids.get(k) ?? [])
  }

  // The new paged endpoint, or the agile one where a site doesn't have it yet.
  async function readSprint(sprintId: string, fields: string[], reconcile: string[]): Promise<unknown[]> {
    const b = await base()
    const q = (extra: Record<string, string>) =>
      new URLSearchParams({
        jql: sprintJql(config.teamId),
        fields: fields.join(','),
        maxResults: '100',
        ...(reconcile.length ? { reconcileIssues: reconcile.join(',') } : {}),
        ...extra,
      }).toString()
    const path = `board/${encodeURIComponent(config.boardId)}/sprint/${encodeURIComponent(sprintId)}/issue`
    const out: unknown[] = []
    try {
      let token = ''
      for (let page = 0; page < 20; page++) {
        const v = rec(await call(`${b}/rest/software/1.0/${path}?${q(token ? { nextPageToken: token } : {})}`))
        out.push(...list(v.issues))
        token = str(v.nextPageToken)
        if (!token || v.isLast === true) return out
      }
      log.debug('pages truncated', { what: 'sprint issues', id: sprintId, pages: 20, n: out.length })
      return out
    } catch (e) {
      if (!(e instanceof JiraFailed && e.status === 404)) throw e
      log.debug('software endpoint missing', { path })
    }
    out.length = 0
    for (let at = 0, page = 0; page < 20; page++) {
      const v = rec(await call(`${b}/rest/agile/1.0/${path}?${q({ startAt: String(at) })}`))
      const issues = list(v.issues)
      out.push(...issues)
      at += issues.length
      if (!issues.length || at >= Number(v.total ?? 0)) break
    }
    return out
  }

  return {
    id: 'jira',
    base,
    async me() {
      const gone = missing()
      if (gone) return gone
      try {
        return { ok: true, value: await whoami() }
      } catch (e) {
        log.warn('me not fetched', { err: errorMessage(e) })
        return fail(e)
      }
    },
    async details(key) {
      const gone = missing()
      if (gone) return gone
      try {
        const v = rec(await call(`${await base()}/rest/api/3/issue/${encodeURIComponent(key)}?fields=description,components,labels`))
        const f = rec(v.fields)
        return {
          ok: true,
          value: {
            description: adfText(f.description).slice(0, DESCRIPTION_MAX),
            components: list(f.components).map(c => str(rec(c).name)).filter(Boolean),
            labels: list(f.labels).map(str).filter(Boolean),
          },
        }
      } catch (e) {
        const f = fail(e)
        log.warn('ticket details not fetched', { id: key, why: f.why, err: f.err })
        return f
      }
    },
    async move(key, statusIds) {
      const gone = missing()
      if (gone) return gone
      try {
        const url = `${await base()}/rest/api/3/issue/${encodeURIComponent(key)}/transitions`
        const all = list(rec(await call(`${url}?expand=transitions.fields`)).transitions).map(rec)
        const reach = all.filter(x => statusIds.includes(str(rec(x.to).id)) && x.isAvailable !== false)
        if (!reach.length) return { ok: false, why: 'failed', err: `no transition to statuses ${statusIds.join(', ')}`, refused: 'no-transition' }
        // Several reach the column: the first that asks for nothing, as
        // Jira's own board would offer it.
        const pick = reach.find(x => !fieldsNeeded(x).length)
        if (!pick) {
          const fields = fieldsNeeded(reach[0] ?? {})
          return { ok: false, why: 'failed', err: `the transition needs ${fields.join(', ')}`, refused: 'needs-fields', fields }
        }
        log.debug('transition picked', { id: key, transition: str(pick.id), n: reach.length })
        await jiraCall(fetch, config, url, { method: 'POST', body: JSON.stringify({ transition: { id: str(pick.id) } }), headers: { 'Content-Type': 'application/json' }, timeoutMs })
        return { ok: true, value: { status: str(rec(pick.to).name) } }
      } catch (e) {
        return fail(e)
      }
    },
    async boards(name) {
      const gone = missing()
      if (gone) return gone
      try {
        // Every page, up to 10 (500 boards): a site with more than one page
        // would otherwise never list a board past the first 50.
        const b = await base()
        const all: unknown[] = []
        for (let page = 0; page < 10; page++) {
          const q = new URLSearchParams({ maxResults: '50', startAt: String(all.length), ...(name.trim() ? { name: name.trim() } : {}) })
          const v = rec(await call(`${b}/rest/agile/1.0/board?${q}`))
          const got = list(v.values)
          all.push(...got)
          if (v.isLast !== false || !got.length) break
          if (page === 9) log.debug('pages truncated', { what: 'boards', pages: 10, n: all.length })
        }
        const value: BoardChoice[] = all.map(x => ({ id: str(rec(x).id), name: str(rec(x).name), project: str(rec(rec(x).location).projectKey) }))
        log.debug('boards found', { n: value.length })
        return { ok: true, value }
      } catch (e) {
        log.warn('boards not found', { err: errorMessage(e) })
        return fail(e)
      }
    },
    async board({ fresh = false, reconcile = [] } = {}) {
      const gone = missing() ?? (config.boardId ? null : { ok: false as const, why: 'missing' as const, err: 'board' })
      if (gone) return gone
      const started = now()
      log.debug('board fetch start', { board: config.boardId, fresh })
      try {
        const [who, m] = await Promise.all([whoami(), boardMeta(fresh)])
        const fields = [...ISSUE_FIELDS, ...(m.pointsField ? [m.pointsField] : [])]
        const issues = m.sprint ? await sprintIssues(m.sprint.id, fields, reconcile) : []
        const tickets = issues.map(i => parseTicket(i, site, m.columns, m.pointsField)).filter((x): x is Ticket => x !== null)
        const board: Board = {
          id: config.boardId,
          name: m.name,
          sprint: m.sprint,
          next: m.next,
          others: m.others,
          columns: m.columns,
          unassigned: tickets.filter(x => !x.assignee),
          mine: tickets.filter(x => x.assignee?.id === who.id),
        }
        log.debug('board fetched', { ms: now() - started, n: tickets.length, sprint: m.sprint?.name ?? '' })
        return { ok: true, value: board }
      } catch (e) {
        const f = fail(e)
        log.warn('board not fetched', { ms: now() - started, why: f.why, err: f.err })
        return f
      }
    },
  }
}
