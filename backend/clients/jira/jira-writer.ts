import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'
import { errorMessage, type Logger } from '../../core/log.ts'
import { t as say } from '../../core/text.ts'
import { type FetchLike, type JiraConfig, JiraFailed, browseUrl, fail, isSprintless, jiraCall, listIn, mayHaveWorked, trimSite } from './jira.ts'
import { OWN_INPUT, SET_BY_US, fieldKind, isSprint, optionsOf } from './field-values.ts'
import { readTeams } from './jira-teams.ts'
import { fieldDefaults } from './options.ts'
import { type FieldSpec, type FiledTicket, type IssueType, type NewTicket, type Result, type SprintChoice, type TeamChoice, type TicketFields, type TicketWriter, Why } from './tracker.ts'
import { FieldKind } from './field-kind.ts'
import { names, picture } from '../../core/pictures.ts'
import { wiki } from './wiki.ts'
import { attachment } from './attachment.ts'

export type JiraWriterOptions = {
  config: JiraConfig
  fetch: FetchLike
  base: () => Promise<string>
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>
  env?: Record<string, string | undefined>
  now?: () => number
  timeoutMs?: number
  metaMs?: number
  read?: (path: string) => Uint8Array
}

const META_PAGES = 20

export function fieldSpecs(values: unknown): FieldSpec[] {
  return list(values)
    .map(rec)
    .flatMap(f => {
      const id = str(f.fieldId) || str(f.key)
      if (!id || SET_BY_US.has(id) || isSprint(f.schema)) return []
      const required = f.required === true && f.hasDefaultValue !== true
      const options = optionsOf(f.allowedValues)
      const kind = fieldKind(id, f.schema, options.length)
      const isMain = required || OWN_INPUT.has(id) || kind === FieldKind.Team
      if (!isMain && !kind) return []
      return [{ id, name: str(f.name) || id, required, multi: str(rec(f.schema).type) === 'array', options, ...(kind ? { kind } : {}), ...(isMain ? {} : { isExtra: true }) }]
    })
}

export function sprintField(values: unknown): IssueType['sprint'] {
  const f = list(values)
    .map(rec)
    .find(x => isSprint(x.schema))
  const id = str(f?.fieldId) || str(f?.key)
  return id ? { id, required: f?.required === true && f.hasDefaultValue !== true } : undefined
}

const typesOf = (v: unknown): { id: string; name: string }[] =>
  listIn({ types: rec(v).issueTypes ?? rec(v).values }, 'types', 'issue types')
    .map(rec)
    .filter(t => t.subtask !== true)
    .map(t => ({ id: str(t.id), name: str(t.name) }))
    .filter(t => t.id && t.name)

const sprintsOf = (v: unknown): SprintChoice[] =>
  list(v)
    .map(rec)
    .flatMap(s => {
      const state = str(s.state)
      return (state === 'active' || state === 'future') && str(s.id) ? [{ id: str(s.id), name: str(s.name), state }] : []
    })

export function missingRequired(t: NewTicket, type: IssueType | undefined): string[] {
  if (!type) return []
  const gone = type.fields
    .filter(f => f.required)
    .filter(f => {
      if (f.id === 'priority') return !t.priority
      if (f.id === 'components') return !t.components?.length
      if (f.id === 'labels') return !t.labels?.length
      if (f.kind) return t.custom?.[f.id] === undefined && !t.people?.some(p => p.id === f.id)
      return true
    })
    .map(f => f.name)
  return type.sprint?.required && !t.sprint ? ['Sprint', ...gone] : gone
}

export function issueBody(t: NewTicket, attached: ReadonlyMap<string, string>): Record<string, unknown> {
  return {
    fields: {
      project: { key: t.project },
      issuetype: { id: t.type },
      summary: t.title,
      description: wiki(t.body, attached),
      ...(t.priority ? { priority: { id: t.priority } } : {}),
      ...(t.components?.length ? { components: t.components.map(id => ({ id })) } : {}),
      ...(t.labels?.length ? { labels: t.labels } : {}),
      ...(t.sprint && t.sprintField ? { [t.sprintField]: Number(t.sprint) } : {}),
      ...t.custom,
    },
  }
}

export function jiraWriter(o: JiraWriterOptions): TicketWriter {
  const { config, fetch, log } = o
  const now = o.now ?? Date.now
  const timeoutMs = o.timeoutMs ?? 20000
  const metaMs = o.metaMs ?? 15 * 60 * 1000
  const env = o.env ?? process.env
  const read = o.read ?? ((path: string) => picture(path, env))
  const json = { 'Content-Type': 'application/json' }
  const call = (url: string, init: { method?: string; body?: Uint8Array | string; headers?: Record<string, string> } = {}) => jiraCall(fetch, config, url, { ...init, timeoutMs })
  let meta: { at: number; board: string; value: TicketFields } | null = null

  async function project(b: string): Promise<string> {
    const board = rec(await call(`${b}/rest/agile/1.0/board/${encodeURIComponent(config.boardId)}`))
    const key = str(rec(board.location).projectKey)
    if (!key) throw new Error(`board ${config.boardId} isn’t on a project, so tickets can’t be made from it`)
    return key
  }

  async function createFields(url: string): Promise<unknown[]> {
    const all: unknown[] = []
    for (let page = 0; page < META_PAGES; page++) {
      const v = rec(await call(`${url}?maxResults=100${all.length ? `&startAt=${all.length}` : ''}`))
      const got = listIn({ fields: v.fields ?? v.values }, 'fields', 'fields')
      all.push(...got)
      if (!got.length || all.length >= Number(v.total ?? 0)) return all
    }
    log.debug('pages truncated', { what: 'fields', pages: META_PAGES, n: all.length })
    return all
  }

  async function accountOf(b: string, project: string, field: string, who: string): Promise<string> {
    const query = new URLSearchParams({ query: who, maxResults: '50', ...(field === 'assignee' ? { project } : {}) })
    const found = list(await call(`${b}/rest/api/3/user/${field === 'assignee' ? 'assignable/search' : 'search'}?${query}`))
      .map(rec)
      .filter(u => u.active !== false && str(u.accountId))
    const is = (v: unknown) => str(v).toLowerCase() === who.toLowerCase()
    const exact = found.filter(u => is(u.accountId) || is(u.emailAddress) || is(u.displayName))
    const left = exact.length ? exact : found
    if (left.length === 1) return str(left[0].accountId)
    throw new Error(left.length ? `${left.length} people match ${who}: use their email` : `nobody in Jira matches ${who}`)
  }

  async function peopleOf(b: string, t: NewTicket): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {}
    for (const p of t.people ?? []) {
      const names = p.multi ? p.who.split(',').map(x => x.trim()).filter(Boolean) : [p.who.trim()]
      try {
        const ids = await Promise.all(names.map(async who => ({ accountId: await accountOf(b, t.project, p.id, who) })))
        out[p.id] = p.multi ? ids : ids[0]
      } catch (e) {
        const f = fail(e)
        throw new JiraFailed(f.why, `${p.name}: ${f.err}`, f.status, f.retryAfter, [p.id])
      }
    }
    return out
  }

  async function readFields(): Promise<TicketFields> {
    const b = await o.base()
    const key = await project(b)
    const p = encodeURIComponent(key)
    const [types, sprints] = await Promise.all([
      call(`${b}/rest/api/3/issue/createmeta/${p}/issuetypes?maxResults=50`),
      call(`${b}/rest/agile/1.0/board/${encodeURIComponent(config.boardId)}/sprint?state=active,future&maxResults=50`).catch((e: unknown) => {
        if (!isSprintless(e)) throw e
        log.debug('board has no sprints', { id: config.boardId, err: errorMessage(e) })
        return { values: [] }
      }),
    ])
    const full: IssueType[] = await Promise.all(
      typesOf(types).map(async t => {
        const all = await createFields(`${b}/rest/api/3/issue/createmeta/${p}/issuetypes/${encodeURIComponent(t.id)}`)
        const sprint = sprintField(all)
        return { ...t, fields: fieldSpecs(all), ...(sprint ? { sprint } : {}) }
      }),
    )
    const field = full.flatMap(t => t.fields).find(f => f.kind === FieldKind.Team)?.id
    return { project: key, types: full, sprints: sprintsOf(listIn(sprints, 'values', 'sprints')), defaults: fieldDefaults(full, config.teamId, config.fieldDefaults), ...(field ? await teams(b, key, field) : { teams: [] }) }
  }

  async function teams(b: string, key: string, field: string): Promise<{ teams: TeamChoice[]; teamsErr?: string }> {
    try {
      return { teams: await readTeams({ get: path => call(`${b}${path}`), project: key, field, chosen: config.teamId, log }) }
    } catch (e) {
      const { why, err } = fail(e)
      log.warn('teams not read', { id: config.boardId, project: key, why, err })
      return { teams: [], teamsErr: err }
    }
  }

  async function fields(fresh = false): Promise<Result<TicketFields>> {
    if (!fresh && meta && meta.board === config.boardId && Math.abs(now() - meta.at) < metaMs) return { ok: true, value: meta.value }
    const started = now()
    try {
      const value = await readFields()
      meta = value.teamsErr ? null : { at: now(), board: config.boardId, value }
      log.debug('ticket fields read', { id: config.boardId, project: value.project, types: value.types.length, teams: value.teams.length, ms: now() - started })
      return { ok: true, value }
    } catch (e) {
      const f = fail(e)
      log.warn('ticket fields not read', { id: config.boardId, why: f.why, err: f.err, ms: now() - started })
      return f
    }
  }

  async function file(t: NewTicket): Promise<Result<FiledTicket>> {
    const started = now()
    const attached = names(t.images)
    let pictures: [string, Uint8Array][]
    try {
      pictures = t.images.map(p => [p, read(p)])
    } catch (e) {
      return { ok: false, why: Why.Failed, err: errorMessage(e) }
    }
    let b: string
    let key: string
    let isAsked = false
    try {
      b = await o.base()
      const custom = { ...t.custom, ...(await peopleOf(b, t)) }
      isAsked = true
      const made = rec(await call(`${b}/rest/api/2/issue`, { method: 'POST', body: JSON.stringify(issueBody({ ...t, custom }, attached)), headers: json }))
      key = str(made.key)
      if (!key) return { ok: false, why: Why.Failed, err: 'Jira gave no ticket key', isUnsure: true }
    } catch (e) {
      const f = fail(e)
      const isUnsure = isAsked && mayHaveWorked(e)
      log.error('ticket not filed', { project: t.project, type: t.type, why: f.why, err: f.err, fields: f.fields ?? [], isUnsure, ms: now() - started })
      return isUnsure ? { ...f, isUnsure } : f
    }
    const warnings: string[] = []
    let isOffSprint = false
    if (t.sprint && !t.sprintField) {
      try {
        await call(`${b}/rest/agile/1.0/sprint/${encodeURIComponent(t.sprint)}/issue`, { method: 'POST', body: JSON.stringify({ issues: [key] }), headers: json })
      } catch (e) {
        isOffSprint = true
        const { why, err } = fail(e)
        warnings.push(`not added to the sprint: ${why === Why.Auth ? say('tickets.notes.sprintDenied', { err }) : err}`)
        log.warn('ticket not added to sprint', { id: key, sprint: t.sprint, why, err })
      }
    }
    let n = 0
    for (const [path, data] of pictures) {
      try {
        await call(`${b}/rest/api/2/issue/${encodeURIComponent(key)}/attachments`, { method: 'POST', ...attachment(attached.get(path) ?? 'image.png', data) })
        n++
      } catch (e) {
        warnings.push(`${attached.get(path)} not attached: ${errorMessage(e)}`)
        log.warn('image not attached', { id: key, path, err: errorMessage(e) })
      }
    }
    log.info('ticket filed', { id: key, project: t.project, sprint: t.sprint ?? '', attached: n, warnings: warnings.length, ms: now() - started })
    return { ok: true, value: { key, url: browseUrl(trimSite(config.site), key), attached: n, warnings, ...(isOffSprint ? { isOffSprint } : {}) } }
  }

  return { id: 'jira', fields, file }
}
