import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'
import { errorMessage, type Logger } from '../../core/log.ts'
import { attachment, names, picture, wiki } from '../proposals/jira.ts'
import { type FetchLike, type JiraConfig, browseUrl, fail, jiraCall, trimSite } from './jira.ts'
import { customKind, isSprint, readTeams, teamDefaults } from './jira-teams.ts'
import type { FieldSpec, FiledTicket, IssueType, NewTicket, Result, SprintChoice, TeamChoice, TicketFields, TicketWriter } from './tracker.ts'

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

const SHOWN = new Set(['priority', 'components', 'labels'])
const SET_BY_US = new Set(['summary', 'description', 'issuetype', 'project', 'reporter', 'attachment', 'issuelinks', 'parent'])

const optionOf = (v: unknown) => ({ id: str(rec(v).id), name: str(rec(v).name) || str(rec(v).value) })

export function fieldSpecs(values: unknown): FieldSpec[] {
  return list(values)
    .map(rec)
    .flatMap(f => {
      const id = str(f.fieldId) || str(f.key)
      if (!id || SET_BY_US.has(id) || isSprint(f.schema)) return []
      const required = f.required === true && f.hasDefaultValue !== true
      const options = list(f.allowedValues).map(optionOf).filter(o => o.id && o.name)
      const kind = customKind(id, str(f.name), f.schema, options.length)
      if (!SHOWN.has(id) && kind !== 'team' && kind !== 'ownTeam' && !required) return []
      return [{ id, name: str(f.name) || id, required, multi: str(rec(f.schema).type) === 'array', options, ...(kind ? { kind } : {}) }]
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
  list(rec(v).issueTypes ?? rec(v).values)
    .map(rec)
    .filter(t => t.subtask !== true)
    .map(t => ({ id: str(t.id), name: str(t.name) }))
    .filter(t => t.id && t.name)

const sprintsOf = (v: unknown): SprintChoice[] =>
  list(rec(v).values)
    .map(rec)
    .flatMap(s => {
      const state = str(s.state)
      return (state === 'active' || state === 'future') && str(s.id) ? [{ id: str(s.id), name: str(s.name), state }] : []
    })

export function customValue(f: FieldSpec, id: string): unknown {
  if (f.kind === 'team') return id
  return f.multi ? [{ id }] : { id }
}

export function missingRequired(t: NewTicket, type: IssueType | undefined): string[] {
  if (!type) return []
  const gone = type.fields
    .filter(f => f.required)
    .filter(f => {
      if (f.id === 'priority') return !t.priority
      if (f.id === 'components') return !t.components?.length
      if (f.id === 'labels') return !t.labels?.length
      if (f.kind) return !t.custom?.[f.id]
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
    if (!key) throw new Error(`board ${config.boardId} isn't on a project, so tickets can't be made from it`)
    return key
  }

  async function readFields(): Promise<TicketFields> {
    const b = await o.base()
    const key = await project(b)
    const p = encodeURIComponent(key)
    const [types, sprints] = await Promise.all([
      call(`${b}/rest/api/3/issue/createmeta/${p}/issuetypes?maxResults=50`),
      call(`${b}/rest/agile/1.0/board/${encodeURIComponent(config.boardId)}/sprint?state=active,future&maxResults=50`).catch((e: unknown) => {
        log.debug('board has no sprints', { id: config.boardId, err: errorMessage(e) })
        return { values: [] }
      }),
    ])
    const full: IssueType[] = await Promise.all(
      typesOf(types).map(async t => {
        const v = rec(await call(`${b}/rest/api/3/issue/createmeta/${p}/issuetypes/${encodeURIComponent(t.id)}?maxResults=100`))
        const all = v.fields ?? v.values
        const sprint = sprintField(all)
        return { ...t, fields: fieldSpecs(all), ...(sprint ? { sprint } : {}) }
      }),
    )
    const field = full.flatMap(t => t.fields).find(f => f.kind === 'team')?.id
    return { project: key, types: full, sprints: sprintsOf(sprints), defaults: teamDefaults(full, config.teamId, config.sprintTeam), ...(field ? await teams(b, key, field) : { teams: [] }) }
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
    if (!fresh && meta && meta.board === config.boardId && now() - meta.at < metaMs) return { ok: true, value: meta.value }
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
      return { ok: false, why: 'failed', err: errorMessage(e) }
    }
    let b: string
    let key: string
    try {
      b = await o.base()
      const made = rec(await call(`${b}/rest/api/2/issue`, { method: 'POST', body: JSON.stringify(issueBody(t, attached)), headers: json }))
      key = str(made.key)
      if (!key) return { ok: false, why: 'failed', err: 'Jira made no ticket key' }
    } catch (e) {
      const f = fail(e)
      log.error('ticket not filed', { project: t.project, why: f.why, err: f.err, ms: now() - started })
      return f
    }
    const warnings: string[] = []
    if (t.sprint && !t.sprintField) {
      try {
        await call(`${b}/rest/agile/1.0/sprint/${encodeURIComponent(t.sprint)}/issue`, { method: 'POST', body: JSON.stringify({ issues: [key] }), headers: json })
      } catch (e) {
        warnings.push(`not added to the sprint: ${errorMessage(e)}`)
        log.warn('ticket not added to sprint', { id: key, sprint: t.sprint, err: errorMessage(e) })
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
    return { ok: true, value: { key, url: browseUrl(trimSite(config.site), key), attached: n, warnings } }
  }

  return { id: 'jira', fields, file }
}
