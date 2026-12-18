import type { Agent } from '../agents/classify.ts'
import { FLAGS, VIEWED } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { load as settings } from '../settings/settings.ts'
import { ChangesError, reviewFiles } from '../services/changes.ts'
import { type Git, gitAsync } from '../services/diff.ts'
import { type FileReview, type Lines, type Review, checkOf, markFlag, reviewOf, reviewedFlags, saveCheck, sigsOf, takeCheck, worktreeLines } from '../services/flags.ts'
import { sigOf } from '../services/viewed.ts'
import type { Context } from './context.ts'
import { Problem, type Request, type Route, bool, conflict, notFound, objectBody, ok, route, str } from './http.ts'
import { RouteScope } from './auth.ts'

export const isFlagsOn = (): boolean => settings()['approvals.flags'] === true

const needCaller = (req: { caller: Agent | null }): Agent => {
  if (!req.caller) throw new Problem(403, 'unknown-caller', 'Only an agent flags its diff', "Only the MCP server's token names an agent")
  return req.caller
}

async function ownFiles(git: Git, cwd: string): Promise<{ root: string; paths: string[] }> {
  try {
    return await reviewFiles(git, cwd)
  } catch (err) {
    if (err instanceof ChangesError) throw new Problem(422, err.type, err.message)
    throw err
  }
}

export type Flagged<F> = { review: Review | null; files: (F & { review?: FileReview })[] }

export async function withReview<F extends { path: string }>(id: string, files: readonly F[], sig: (path: string) => Promise<string>, lines: Lines, extra?: (f: F) => FileReview['apart']): Promise<Flagged<F>> {
  if (!isFlagsOn() || !id) return { review: null, files: [...files] }
  const { review, files: byPath } = await reviewOf(checkOf(FLAGS, id), files, sig, lines, reviewedFlags(VIEWED, id))
  return {
    review,
    files: files.map(f => {
      const r = byPath.get(f.path) ?? { isChecked: false, flags: [], apart: [] }
      const more = extra?.(f) ?? []
      return { ...f, review: more.length ? { ...r, isChecked: true, apart: [...more, ...r.apart] } : r }
    }),
  }
}

export const worktreeReview = <F extends { path: string }>(id: string, root: string, files: readonly F[]) => withReview(id, files, p => sigOf(root, p), worktreeLines(root))

export async function uncheckedOf(git: Git, id: string, cwd: string): Promise<string[]> {
  const { root, paths } = await ownFiles(git, cwd)
  const check = checkOf(FLAGS, id)
  const out: string[] = []
  for (const p of paths) if (!check || check.files[p] !== (await sigOf(root, p))) out.push(p)
  return out
}

export async function reviewFlag(ctx: Context, req: Request, id: string, more: { proposal?: string } = {}) {
  const o = objectBody(await req.body())
  const flag = str(o, 'id', { required: true }) ?? ''
  const reviewed = bool(o, 'reviewed') ?? true
  if (!markFlag(VIEWED, id, checkOf(FLAGS, id), flag, reviewed)) throw conflict('flag-gone', t('desktop.api.flagGone'))
  ctx.log.info('flag reviewed', { id, ...more, flag, reviewed })
  return ok({ id: flag, reviewed })
}

export function flagRoutes(ctx: Context, git: Git = gitAsync): Route[] {
  return [
    route('PUT', '/v1/flags', RouteScope.Propose, async req => {
      const a = needCaller(req)
      if (!isFlagsOn()) throw conflict('flags-off', t('desktop.api.flagsOff'))
      if (!a.cwd) throw new Problem(422, 'not-a-repo', t('desktop.api.noFolderOf', { title: a.title }))
      const o = objectBody(await req.body())
      const cwd = typeof o.worktree === 'string' && o.worktree ? o.worktree : a.cwd
      const { root, paths } = await ownFiles(git, cwd)
      const taken = await takeCheck(o, new Set(paths), worktreeLines(root))
      const files = await sigsOf(root, paths)
      saveCheck(FLAGS, a.id, { at: Date.now(), files, flags: taken.flags, apart: taken.apart })
      ctx.log.info('review flagged', { id: a.id, files: paths.length, flags: taken.flags.length, apart: taken.apart.length, ignored: taken.ignored.length })
      ctx.publish()
      return ok({ files: paths.length, flags: taken.flags.length, apart: taken.apart.length, ignored: taken.ignored })
    }),

    route('PUT', '/v1/agents/{agentId}/flags/reviewed', RouteScope.Act, req => {
      const a = ctx.agent(req.params.agentId)
      if (!a) throw notFound(t('desktop.api.agentGone'))
      return reviewFlag(ctx, req, a.id)
    }),
  ]
}
