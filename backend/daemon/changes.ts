// What an agent changed in its folder, for the desktop's Changes tab: the
// files against a base (uncommitted, the branch against main, one commit),
// each with whether it's marked Viewed as it is now, one file's diff, and
// marking a file Viewed. git is read here, the way the push review reads it
// (services/diff.ts), never asked to run anything of the repo's.

import type { Agent } from '../agents/classify.ts'
import { VIEWED } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { type Base, ChangesError, changesOf, fileDiffOf, isCommit, reviewFiles } from '../services/changes.ts'
import { gitAsync } from '../services/diff.ts'
import { markAllViewed, sigOf, viewedOf } from '../services/viewed.ts'
import type { Context } from './context.ts'
import { Problem, type Route, bool, invalid, notFound, objectBody, ok, pathsOf, route } from './http.ts'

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
      const c = await read(() => ctx.log.span('changes read', { id: a.id, base: base ?? '' }, () => changesOf(gitAsync, a.cwd, { base, space: yes(req.query, 'space') }), { level: 'debug', failLevel: 'debug' }))
      const marks = viewedOf(VIEWED, a.id)
      const files = await Promise.all(c.files.map(async f => ({ ...f, viewed: f.path in marks && marks[f.path] === (await sigOf(c.root, f.path)) })))
      return ok({ ...c, files })
    }),

    // Marked as the file is now: once it changes it counts as not viewed.
    // Only files the base lists, so a path from a request never names
    // another file to read. Several at once are all marked or none.
    route('PUT', '/v1/agents/{agentId}/changes/viewed', 'act', async req => {
      const a = agent(req.params.agentId)
      const o = objectBody(await req.body())
      const { paths: asked, isList } = pathsOf(o)
      const viewed = bool(o, 'viewed') ?? true
      const base = o.base === undefined || o.base === null ? undefined : baseOf(new URLSearchParams({ base: String(o.base) }))
      const { root, paths } = await read(async () => {
        if (base === undefined) return reviewFiles(gitAsync, a.cwd)
        const c = await changesOf(gitAsync, a.cwd, { base })
        return { root: c.root, paths: c.files.map(f => f.path) }
      })
      const stray = asked.find(p => !paths.includes(p))
      if (stray !== undefined) throw new Problem(422, 'not-changed', t('desktop.api.notChanged', { path: stray }))
      const sigs = new Map(await Promise.all(asked.map(async p => [p, viewed ? await sigOf(root, p) : null] as const)))
      markAllViewed(VIEWED, a.id, sigs)
      ctx.log.info('file viewed', { id: a.id, ...(isList ? { paths: asked } : { path: asked[0] }), viewed })
      return ok(isList ? { paths: asked, viewed } : { path: asked[0], viewed })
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
