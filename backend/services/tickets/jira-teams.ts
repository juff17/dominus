import { list, text as str } from '../../core/coerce.ts'
import { rec } from '../../core/json.ts'
import type { Logger } from '../../core/log.ts'
import type { TeamChoice } from './tracker.ts'

const ROUNDS = 20
const PAGE = 100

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
