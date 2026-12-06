// What an agent changed in its folder, for the desktop's Changes tab: the
// files against a base (uncommitted, the branch against main, one commit)
// and one file's diff. git is read here, the way the push review reads it
// (services/diff.ts), never asked to run anything of the repo's.

import type { Agent } from '../agents/classify.ts'
import { t } from '../core/text.ts'
import { type Base, ChangesError, changesOf, fileDiffOf, isCommit } from '../services/changes.ts'
import { gitAsync } from '../services/diff.ts'
import type { Context } from './context.ts'
import { Problem, type Route, invalid, notFound, ok, route } from './http.ts'

// A base the request names: work, branch, or a commit's id, nothing git
// could read as an option or a range. Left out, the default (the branch,
// else the uncommitted changes).
function baseOf(q: URLSearchParams): Base | undefined {
  const b = q.get('base')
  if (b === null || b === '') return undefined
  if (b === 'work' || b === 'branch' || isCommit(b)) return b
  throw invalid('base', t('desktop.api.badBase'))
}

const yes = (q: URLSearchParams, key: string): boolean => q.get(key) === 'true'

// git's refusal, a folder that isn't a repo or a branch with no main, is a
// 422 saying why.
async function read<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f()
  } catch (err) {
    if (err instanceof ChangesError) throw new Problem(422, err.type, err.message)
    throw err
  }
}

export function changeRoutes(ctx: Context): Route[] {
  const agent = (id: string): Agent => {
    const a = ctx.agent(id)
    if (!a) throw notFound(t('desktop.api.agentGone'))
    if (!a.cwd) throw new Problem(422, 'not-a-repo', t('desktop.api.noFolderOf', { title: a.title }))
    return a
  }
  return [
    route('GET', '/v1/agents/{agentId}/changes', 'read', async req => {
      const a = agent(req.params.agentId)
      const base = baseOf(req.query)
      return ok(await read(() => ctx.log.span('changes read', { id: a.id, base: base ?? '' }, () => changesOf(gitAsync, a.cwd, { base, space: yes(req.query, 'space') }), { level: 'debug', failLevel: 'debug' })))
    }),

    route('GET', '/v1/agents/{agentId}/changes/diff', 'read', async req => {
      const a = agent(req.params.agentId)
      const base = baseOf(req.query)
      const path = req.query.get('path') ?? ''
      if (!path) throw invalid('path', t('desktop.api.noPath'))
      return ok(await read(() => fileDiffOf(gitAsync, a.cwd, path, { base, space: yes(req.query, 'space'), full: yes(req.query, 'full') })))
    }),
  ]
}
