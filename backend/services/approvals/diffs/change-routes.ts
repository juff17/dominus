import type { Agent } from '../../../agents/classify.ts'
import { VIEWED } from '../../../core/paths.ts'
import { t } from '../../../core/text.ts'
import { type Base, ChangesError, changesOf, fileDiffOf, isCommit, listedSig, reviewFiles } from './changes.ts'
import { gitAsync } from './diff.ts'
import { markAllViewed, sigOf, viewedOf } from './viewed.ts'
import type { Context } from '../../../server/context.ts'
import { Problem, conflict, invalid, none, notFound } from '../../../server/http.ts'
import { serving } from '../../../server/serve.ts'
import { Level } from '../../../core/log.ts'
import type { Part } from '../../../server/module.ts'
import { DIFF_API } from './api.ts'
import { worktreeReview } from './flag-review.ts'
import { reviewFlag } from './flag-routes.ts'

type Viewed = { paths: readonly string[]; isOn: boolean; base?: string; space?: boolean; revs?: Readonly<Record<string, string>> }

const serve = serving(DIFF_API)

function baseOf(b = ''): Base | undefined {
  if (b === '') return undefined
  if (b === 'work' || b === 'branch' || isCommit(b)) return b
  throw invalid('base', t('desktop.api.badBase'))
}

async function read<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f()
  } catch (err) {
    if (err instanceof ChangesError) throw new Problem(422, err.type, err.message)
    throw err
  }
}

export function changeRoutes(ctx: Context, seen: (a: Agent) => void): Part {
  const onBoard = (id: string): Agent => {
    const a = ctx.agent(id)
    if (!a) throw notFound(t('desktop.api.agentGone'))
    return a
  }
  const agent = (id: string): Agent => {
    const a = onBoard(id)
    if (!a.cwd) throw new Problem(422, 'not-a-repo', t('desktop.api.noFolderOf', { title: a.title }))
    return a
  }
  const view = async (a: Agent, { paths, isOn, base: asked, space, revs }: Viewed) => {
    const given = [...new Set(paths)]
    const base = baseOf(asked)
    if (base !== undefined && isCommit(base)) throw new Problem(422, 'one-commit', t('desktop.api.oneCommit'))
    const shown = isOn && revs ? new Map(Object.entries(revs)) : null
    const { root, paths: changed, revOf } = await read(async () => {
      if (base === undefined && !shown) return { ...(await reviewFiles(gitAsync, a.cwd)), revOf: null }
      const c = await changesOf(gitAsync, a.cwd, { base, space })
      return { root: c.root, paths: c.files.map(f => f.path), revOf: new Map(c.files.map(f => [f.path, f.rev])) }
    })
    const stray = given.find(p => !changed.includes(p))
    if (stray !== undefined) throw new Problem(422, 'not-changed', t('desktop.api.notChanged', { path: stray }))
    const moved = given.find(p => shown?.has(p) && shown.get(p) !== revOf?.get(p))
    if (moved !== undefined) throw conflict('changed-since', t('desktop.api.changedSinceShown', { path: moved }))
    const sig = (p: string): string | null => listedSig(a.cwd, { base, space }, p, shown?.get(p) ?? '')
    markAllViewed(VIEWED, a, new Map(await Promise.all(given.map(async p => [p, isOn ? (sig(p) ?? (await sigOf(root, p))) : null] as const))))
    ctx.changed('marks', a.id)
    ctx.log.info('file viewed', { id: a.id, paths: given, viewed: isOn })
  }
  const routes = [
    serve('GET /v1/agents/{agentId}/changes', async ({ params, query, answer }) => {
      const a = agent(params.agentId)
      const base = baseOf(query.base)
      const c = await read(() => ctx.log.span('changes read', { id: a.id, base: base ?? '' }, () => changesOf(gitAsync, a.cwd, { base, space: query.space }), { level: Level.Debug, failLevel: Level.Debug }))
      if (isCommit(c.base)) return answer(200, { ...c, review: null })
      const marks = viewedOf(VIEWED, a)
      const files = await Promise.all(c.files.map(async f => ({ ...f, viewed: f.path in marks && marks[f.path] === (await sigOf(c.root, f.path)) })))
      return answer(200, { ...c, ...(await worktreeReview(a, c.root, files)) })
    }),

    serve('PUT /v1/agents/{agentId}/marks', async ({ params: { agentId }, body: { isSeen, viewed, reviewed } }) => {
      if (viewed) await view(agent(agentId), viewed)
      const a = onBoard(agentId)
      if (reviewed) reviewFlag(ctx, a, reviewed)
      if (isSeen) seen(a)
      return none()
    }),

    serve('GET /v1/agents/{agentId}/changes/diff', async ({ params, query, answer }) => {
      const a = agent(params.agentId)
      const base = baseOf(query.base)
      if (!query.path) throw invalid('path', t('desktop.api.noPath'))
      return answer(200, await read(() => fileDiffOf(gitAsync, a.cwd, query.path, { base, space: query.space, full: query.full, rev: query.rev ?? '' })))
    }),
  ]
  return { routes }
}
