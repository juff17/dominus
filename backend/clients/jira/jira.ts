import { list, text as str } from '../../core/coerce.ts'
import { maybeNum, rec } from '../../core/json.ts'
import { errCode, errorMessage, type Logger } from '../../core/log.ts'
import { parseJson } from '../../core/parse.ts'
import { type Board, type BoardChoice, type Column, type Failure, type Person, Phase, Refusal, type Sprint, type Ticket, type Tracker, Why } from './tracker.ts'
import type { Settings } from '../../settings/catalog.ts'
import { TokenKind } from '../../settings/env.ts'
import { iconPath } from './icons.ts'
import { COMMENTS_SHOWN, TEXT_QUERY, parseText } from './ticket-text.ts'

export type JiraLogin = { site: string; email: string; token: string; kind: 'scoped' | 'classic' }

export type JiraConfig = JiraLogin & {
  cloudId: string
  boardId: string
  teamId: string
  fieldDefaults: string[]
}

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
  metaMs?: number
  onCloudId?: (id: string) => void
}

export class JiraFailed extends Error {
  readonly why: Why
  readonly status?: number
  readonly retryAfter?: number
  readonly fields?: string[]
  readonly isUnsent: boolean
  constructor(why: Why, message: string, status?: number, retryAfter?: number, fields?: string[], isUnsent = false) {
    super(message)
    this.why = why
    this.status = status
    this.retryAfter = retryAfter
    this.fields = fields
    this.isUnsent = isUnsent
  }
}

export function mayHaveWorked(e: unknown): boolean {
  if (!(e instanceof JiraFailed)) return false
  return e.status === undefined ? !e.isUnsent : e.status < 300 || e.status >= 500
}

export const fail = (e: unknown): Failure =>
  e instanceof JiraFailed
    ? { ok: false, why: e.why, err: e.message, status: e.status, retryAfter: e.retryAfter, ...(e.fields?.length ? { fields: e.fields } : {}) }
    : { ok: false, why: Why.Failed, err: errorMessage(e) }

const basic = (c: JiraLogin): string => `Basic ${Buffer.from(`${c.email}:${c.token}`).toString('base64')}`

export type CallOptions = { method?: string; body?: Uint8Array | string; headers?: Record<string, string>; auth?: boolean; timeoutMs?: number }

const NO_CONNECTION: readonly unknown[] = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']
const causeOf = (e: unknown): unknown => (e instanceof Error ? (e.cause ?? e) : e)

function whyNoAnswer(e: unknown, ms: number): string {
  if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) return `timed out after ${Math.round(ms / 1000)} s`
  return errorMessage(causeOf(e))
}

function jiraSays(text: string): string {
  if (!text.trim()) return ''
  const body = parseJson(text)
  if (!body.ok) return 'its reason wasn’t JSON'
  const r = rec(body.value)
  const said = [...list(r.errorMessages).map(str), ...Object.values(rec(r.errors)).map(str)].filter(Boolean)
  return said.join('; ').replace(/\s+/g, ' ').trim().slice(0, 200)
}
export async function jiraCall(fetch: FetchLike, c: JiraLogin, url: string, { method = 'GET', body, headers = {}, auth = true, timeoutMs = 10000 }: CallOptions = {}): Promise<unknown> {
  const path = new URL(url).pathname
  const all: Record<string, string> = { Accept: 'application/json', ...headers, ...(auth ? { Authorization: basic(c) } : {}) }
  let r: Awaited<ReturnType<FetchLike>>
  let text: string
  try {
    r = await fetch(url, { method, headers: all, ...(body !== undefined ? { body } : {}), redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    const said = async () => {
      const why = await r.text().then(jiraSays, (e: unknown) => `its reason couldn’t be read, ${whyNoAnswer(e, timeoutMs)}`)
      return why ? `: ${why}` : ''
    }
    if (r.status === 401 || r.status === 403) throw new JiraFailed(Why.Auth, `HTTP ${r.status} on ${path}${await said()}`, r.status)
    if (r.status === 429) {
      const after = Number(r.headers?.get('Retry-After'))
      throw new JiraFailed(Why.Limited, 'HTTP 429', 429, Number.isFinite(after) && after > 0 ? after : 30)
    }
    text = await r.text()
    if (!r.ok) {
      const why = jiraSays(text)
      const body = parseJson(text)
      throw new JiraFailed(Why.Failed, `HTTP ${r.status} on ${path}${why ? `: ${why}` : ''}`, r.status, undefined, body.ok ? Object.keys(rec(rec(body.value).errors)) : [])
    }
  } catch (e) {
    if (e instanceof JiraFailed) throw e
    throw new JiraFailed(Why.Failed, `Jira didn’t answer on ${path}: ${whyNoAnswer(e, timeoutMs)}`, undefined, undefined, undefined, NO_CONNECTION.includes(errCode(causeOf(e))))
  }
  try {
    return text ? JSON.parse(text) : null
  } catch {
    throw new JiraFailed(Why.Failed, `Not JSON from ${path}`, r.status)
  }
}

function issuesIn(v: Record<string, unknown>, path: string): unknown[] {
  if (!Array.isArray(v.issues)) throw new JiraFailed(Why.Failed, `No list of tickets from ${path}`)
  return v.issues
}

export async function cloudBase(fetch: FetchLike, c: JiraLogin, timeoutMs?: number): Promise<{ base: string; cloudId: string }> {
  const info = rec(await jiraCall(fetch, c, `${trimSite(c.site)}/_edge/tenant_info`, { auth: false, timeoutMs }))
  const id = str(info.cloudId)
  if (!id || !/^[A-Za-z0-9-]+$/.test(id)) throw new JiraFailed(Why.Failed, `No cloud id from ${trimSite(c.site)}/_edge/tenant_info`)
  return { base: `https://api.atlassian.com/ex/jira/${id}`, cloudId: id }
}

export type LoginCheck = { ok: true; name: string } | { ok: false; why: Why; err: string }

export async function checkLogin(fetch: FetchLike, c: JiraLogin, timeoutMs = 10000): Promise<LoginCheck> {
  const login = { ...c, site: trimSite(c.site) }
  const gone = [!login.site && 'site', !login.email && 'email', !login.token && 'token'].filter(Boolean)
  if (gone.length) return { ok: false, why: Why.Missing, err: `no ${gone.join(', ')}` }
  try {
    const base = login.kind === TokenKind.Classic ? login.site : (await cloudBase(fetch, login, timeoutMs)).base
    const me = rec(await jiraCall(fetch, login, `${base}/rest/api/3/myself`, { timeoutMs }))
    return { ok: true, name: str(me.displayName) || str(me.accountId) }
  } catch (e) {
    const f = fail(e)
    return { ok: false, why: f.why, err: f.err }
  }
}

export const isSprintless = (e: unknown): boolean => e instanceof JiraFailed && e.status === 400

export const trimSite = (site: string): string => site.trim().replace(/\/+$/, '')
export const siteUrl = (site: string): string => {
  const s = trimSite(site)
  return !s || /^https?:\/\//i.test(s) ? s : `https://${s}`
}
export const browseUrl = (site: string, key: string): string => `${trimSite(site)}/browse/${encodeURIComponent(key)}`

const PHASE: Record<string, Phase> = { new: Phase.Todo, indeterminate: Phase.Doing, done: Phase.Done }

export function columnPhase(categories: string[], index: number, count: number): { phase: Phase; started: boolean } {
  const known = categories.filter(c => Object.hasOwn(PHASE, c))
  if (known.length) {
    const all = (c: string) => known.every(k => k === c)
    const phase: Phase = all('new') ? Phase.Todo : all('done') ? Phase.Done : Phase.Doing
    return { phase, started: known.length === categories.length && all('indeterminate') }
  }
  const phase: Phase = index === 0 ? Phase.Todo : index === count - 1 ? Phase.Done : Phase.Doing
  return { phase, started: false }
}

export type BoardMeta = { name: string; columns: Column[]; pointsField: string }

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

const personOf = (v: unknown): Person | undefined => (str(rec(v).accountId) ? { id: str(rec(v).accountId), name: str(rec(v).displayName) } : undefined)

function parseTicket(issue: unknown, site: string, columns: readonly Column[], pointsField: string): Ticket | null {
  const i = rec(issue)
  const f = rec(i.fields)
  const key = str(i.key)
  const statusId = str(rec(f.status).id)
  const column = columns.find(c => c.statusIds.includes(statusId))
  if (!key || !column) return null
  return {
    key,
    title: str(f.summary),
    url: browseUrl(site, key),
    column: column.id,
    type: str(rec(f.issuetype).name).toLowerCase(),
    typeIcon: iconPath(str(rec(f.issuetype).iconUrl), site),
    priority: str(rec(f.priority).name) || undefined,
    priorityIcon: iconPath(str(rec(f.priority).iconUrl), site),
    points: pointsField ? maybeNum(f[pointsField]) : undefined,
    parent: str(rec(rec(f.parent).fields).summary) || undefined,
    assignee: personOf(f.assignee),
    updated: str(f.updated),
  }
}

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

export const DESCRIPTION_MAX = 6000

function fieldsNeeded(transition: Record<string, unknown>): string[] {
  return Object.entries(rec(transition.fields)).flatMap(([id, f]) => (rec(f).required === true && rec(f).hasDefaultValue !== true ? [str(rec(f).name) || id] : []))
}

const ISSUE_FIELDS = ['summary', 'status', 'assignee', 'priority', 'issuetype', 'updated', 'parent']

export function sprintJql(teamId: string): string {
  const who = '(assignee is EMPTY OR assignee = currentUser())'
  return teamId ? `${who} AND "Team[Team]" = ${teamId}` : who
}

export function jiraClient({ config, fetch, log, timeoutMs = 10000, now = Date.now, metaMs = 15 * 60 * 1000, onCloudId }: JiraOptions): Tracker & {
  base(): Promise<string>
} {
  const site = trimSite(config.site)
  let cloudId = config.cloudId
  let me: Promise<Person> | null = null
  let meta: { at: number; value: BoardMeta & ReturnType<typeof pickSprint> } | null = null
  const ids = new Map<string, string>()

  const call = (url: string, auth = true): Promise<unknown> => jiraCall(fetch, config, url, { auth, timeoutMs })

  let asking: Promise<string> | null = null
  async function base(): Promise<string> {
    if (config.kind === TokenKind.Classic) return site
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
    return gone.length ? { ok: false, why: Why.Missing, err: gone.join(', ') } : null
  }

  function whoami(): Promise<Person> {
    me ??= base()
      .then(b => call(`${b}/rest/api/3/myself`))
      .then(v => ({ id: str(rec(v).accountId), name: str(rec(v).displayName) }))
      .catch((err: unknown) => {
        me = null
        throw err
      })
    return me
  }

  async function boardMeta(fresh: boolean) {
    if (!fresh && meta && now() - meta.at < metaMs) return meta.value
    const b = await base()
    const id = encodeURIComponent(config.boardId)
    const [conf, statuses, sprints] = await Promise.all([
      call(`${b}/rest/agile/1.0/board/${id}/configuration`),
      call(`${b}/rest/api/3/status`).catch((e: unknown) => {
        if (!(e instanceof JiraFailed && e.why === Why.Auth)) throw e
        log.warn('statuses not fetched', { err: errorMessage(e) })
        return []
      }),
      call(`${b}/rest/agile/1.0/board/${id}/sprint?state=active,future&maxResults=50`).catch((e: unknown) => {
        if (!isSprintless(e)) throw e
        log.debug('board has no sprints', { id: config.boardId })
        return { values: [] }
      }),
    ])
    const value = { ...parseMeta(conf, statuses), ...pickSprint(rec(sprints).values) }
    meta = { at: now(), value }
    return value
  }

  async function sprintIssues(sprintId: string, fields: string[], keys: string[]): Promise<unknown[]> {
    const out = await readSprint(sprintId, fields, reconcileIds(keys))
    for (const i of out) {
      const key = str(rec(i).key)
      const id = str(rec(i).id)
      if (key && id) ids.set(key, id)
    }
    return out
  }

  function reconcileIds(keys: string[]): string[] {
    const unknown = keys.filter(k => !ids.has(k))
    if (unknown.length) log.debug('reconcile skipped', { keys: unknown })
    return keys.flatMap(k => ids.get(k) ?? [])
  }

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
        out.push(...issuesIn(v, path))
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
      const issues = issuesIn(v, path)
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
    async text(key) {
      const gone = missing()
      if (gone) return gone
      const started = now()
      try {
        const url = `${await base()}/rest/api/3/issue/${encodeURIComponent(key)}`
        const [issue, comments] = await Promise.all([
          call(`${url}?${TEXT_QUERY}`),
          call(`${url}/comment?orderBy=-created&maxResults=${COMMENTS_SHOWN}`).catch((e: unknown) => {
            log.warn('ticket comments not fetched', { id: key, err: errorMessage(e) })
            return null
          }),
        ])
        log.debug('ticket text fetched', { id: key, ms: now() - started })
        return { ok: true, value: parseText(issue, comments, k => browseUrl(site, k), url => iconPath(url, site)) }
      } catch (e) {
        const f = fail(e)
        log.warn('ticket text not fetched', { id: key, ms: now() - started, why: f.why, err: f.err })
        return f
      }
    },
    async standing(key) {
      const gone = missing()
      if (gone) return gone
      try {
        const f = rec(rec(await call(`${await base()}/rest/api/3/issue/${encodeURIComponent(key)}?fields=assignee,status`)).fields)
        const statusId = str(rec(f.status).id)
        if (!statusId) throw new JiraFailed(Why.Failed, `No status for ${key}`)
        return { ok: true, value: { statusId, assignee: personOf(f.assignee) } }
      } catch (e) {
        return fail(e)
      }
    },
    async assign(key, accountId) {
      const gone = missing()
      if (gone) return gone
      try {
        const url = `${await base()}/rest/api/3/issue/${encodeURIComponent(key)}/assignee`
        await jiraCall(fetch, config, url, { method: 'PUT', body: JSON.stringify({ accountId }), headers: { 'Content-Type': 'application/json' }, timeoutMs })
        return { ok: true, value: null }
      } catch (e) {
        return fail(e)
      }
    },
    async move(key, statusIds) {
      const gone = missing()
      if (gone) return gone
      try {
        const url = `${await base()}/rest/api/3/issue/${encodeURIComponent(key)}/transitions`
        const all = list(rec(await call(`${url}?expand=transitions.fields`)).transitions).map(rec)
        const reach = all.filter(x => statusIds.includes(str(rec(x.to).id)) && x.isAvailable !== false)
        if (!reach.length) return { ok: false, why: Why.Failed, err: `no transition to statuses ${statusIds.join(', ')}`, refused: Refusal.NoTransition }
        const pick = reach.find(x => !fieldsNeeded(x).length)
        if (!pick) {
          const fields = fieldsNeeded(reach[0] ?? {})
          return { ok: false, why: Why.Failed, err: `the transition needs ${fields.join(', ')}`, refused: Refusal.NeedsFields, fields }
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
      const gone = missing() ?? (config.boardId ? null : { ok: false as const, why: Why.Missing, err: 'board' })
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
          pointsField: m.pointsField,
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

export function configOf(env: Record<string, string>, v: Settings): JiraConfig {
  return {
    site: trimSite(env.JIRA_SITE ?? ''),
    email: env.JIRA_EMAIL ?? '',
    token: env.JIRA_API_TOKEN ?? '',
    kind: env.JIRA_TOKEN_KIND === 'classic' ? TokenKind.Classic : TokenKind.Scoped,
    cloudId: v['jira.cloudId'],
    boardId: v['jira.board'],
    teamId: v['jira.teamId'],
    fieldDefaults: v['jira.fieldDefaults'],
  }
}
