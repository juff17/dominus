import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import type { FieldSpec, IssueType, TeamChoice } from './tracker.ts'

const ROUNDS = 20
const PAGE = 100
const TEAM_TYPE = 'com.atlassian.teams:rm-teams-custom-field-team'
const SPRINT_TYPE = 'com.pyxis.greenhopper.jira:gh-sprint'

export const isSprint = (schema: unknown): boolean => str(rec(schema).custom) === SPRINT_TYPE

export function customKind(id: string, name: string, schema: unknown, options: number): FieldSpec['kind'] {
  const s = rec(schema)
  if (str(s.type) === 'team' || str(s.custom) === TEAM_TYPE) return 'team'
  if (!id.startsWith('customfield_') || !options) return undefined
  return /\bteam\b/i.test(name) ? 'ownTeam' : 'choice'
}

export function teamDefaults(types: readonly IssueType[], teamId: string, sprintTeam: string): Record<string, string> {
  const all = types.flatMap(t => t.fields)
  const team = all.find(f => f.kind === 'team')
  const [field, value] = sprintTeam.split('=')
  const own = all.find(f => f.kind === 'ownTeam' && f.id === field && f.options.some(o => o.id === value))
  return { ...(team && teamId ? { [team.id]: teamId } : {}), ...(own && value ? { [own.id]: value } : {}) }
}

type TeamQuery = {
  get: (path: string) => Promise<unknown>
  project: string
  field: string
  chosen: string
  log: Pick<Logger, 'debug'>
}

export async function readTeams({ get, project, field, chosen, log }: TeamQuery): Promise<TeamChoice[]> {
  const found = new Map<string, string>()
  const search = async (jql: string, most: number): Promise<{ isNew: boolean; isLast: boolean }> => {
    const v = rec(await get(`/rest/api/3/search/jql?${new URLSearchParams({ jql, fields: field, maxResults: String(most) })}`))
    const before = found.size
    for (const issue of list(v.issues)) {
      const team = rec(rec(rec(issue).fields)[field])
      const id = str(team.id)
      if (id) found.set(id, str(team.name) || str(team.title))
    }
    return { isNew: found.size > before, isLast: v.isLast === true }
  }
  const all = `project = "${project}" AND "Team[Team]" is not EMPTY`
  for (let round = 0; ; round++) {
    if (round === ROUNDS) {
      log.debug('pages truncated', { what: 'teams', project, pages: ROUNDS, n: found.size })
      break
    }
    const rest = found.size ? ` AND "Team[Team]" not in (${[...found.keys()].join(', ')})` : ''
    const r = await search(`${all}${rest} ORDER BY updated DESC`, PAGE)
    if (!r.isNew || r.isLast) break
  }
  if (chosen && !found.has(chosen)) await search(`"Team[Team]" = ${chosen}`, 1)
  return [...found]
    .map(([id, name]) => ({ id, name }))
    .filter(t => t.name)
    .sort((a, b) => a.name.localeCompare(b.name))
}
