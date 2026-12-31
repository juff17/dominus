import type { Agent } from '../../../agents/classify.ts'
import { errorMessage } from '../../../core/log.ts'
import { FLAGS, VIEWED } from '../../../core/paths.ts'
import { t } from '../../../core/text.ts'
import { load as settings } from '../../../settings/settings.ts'
import { ChangesError, type ReviewFiles, reviewFiles } from './changes.ts'
import { type Git, gitAsync } from './diff.ts'
import { type FileReview, type Lines, type Review, checkOf, findWeakened, markFlag, reviewOf, reviewedFlags, saveCheck, sigsOf, takeCheck, worktreeLines } from './flags.ts'
import { sigOf } from './viewed.ts'
import type { Context } from '../../../server/context.ts'
import { Problem, type Request, bool, conflict, notFound, objectBody, ok, route, str } from '../../../server/http.ts'
import { RouteScope } from '../../../server/auth.ts'
import type { Part } from '../../../server/module.ts'

export const isFlagsOn = (): boolean => settings()['approvals.flags'] === true

const needCaller = (req: { caller: Agent | null }): Agent => {
  if (!req.caller) throw new Problem(403, 'unknown-caller', 'Only an agent flags its diff', 'Only the MCP server’s token names an agent')
  return req.caller
}

async function ownFiles(git: Git, cwd: string): Promise<ReviewFiles> {
  try {
    return await reviewFiles(git, cwd)
  } catch (err) {
    if (err instanceof ChangesError) throw new Problem(422, err.type, err.message)
    throw err
  }
}

export type Flagged<F> = { review: Review | null; files: (F & { review?: FileReview })[] }

export async function withReview<F extends { path: string }>(id: string, files: readonly F[], sig: (path: string) => Promise<string>, lines: Lines, isFromBase?: (f: F) => boolean): Promise<Flagged<F>> {
  if (!isFlagsOn() || !id) return { review: null, files: [...files] }
  const { review, files: byPath } = await reviewOf(checkOf(FLAGS, id), files, sig, lines, reviewedFlags(VIEWED, id))
  return {
    review,
    files: files.map(f => {
      const r = byPath.get(f.path) ?? { isChecked: false, flags: [] }
      return { ...f, review: isFromBase?.(f) ? { ...r, isChecked: true } : r }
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

export function flagRoutes(ctx: Context, git: Git = gitAsync): Part {
  const routes = [
    route('PUT', '/v1/flags', RouteScope.Propose, async req => {
      const a = needCaller(req)
      if (!isFlagsOn()) throw conflict('flags-off', t('desktop.api.flagsOff'))
      if (!a.cwd) throw new Problem(422, 'not-a-repo', t('desktop.api.noFolderOf', { title: a.title }))
      const o = objectBody(await req.body())
      const cwd = str(o, 'worktree') || a.cwd
      const own = await ownFiles(git, cwd)
      const { root, paths } = own
      const files = await sigsOf(root, paths)
      const taken = await takeCheck(o, new Set(paths), worktreeLines(root))
      const found = await findWeakened(git, own, worktreeLines(root)).catch((err: unknown) => {
        throw new Problem(422, 'git-failed', errorMessage(err))
      })
      saveCheck(FLAGS, a.id, { at: Date.now(), files, flags: [...taken.flags, ...found] })
      ctx.log.info('review flagged', { id: a.id, files: paths.length, flags: taken.flags.length, found: found.length, ignored: taken.ignored.length })
      ctx.publish()
      return ok({ files: paths.length, flags: taken.flags.length, ignored: taken.ignored, added: found.map(f => `${f.path}${f.start ? `:${f.start}` : ''}: ${f.why}`) })
    }),

    route('PUT', '/v1/agents/{agentId}/flags/reviewed', RouteScope.Act, req => {
      const a = ctx.agent(req.params.agentId)
      if (!a) throw notFound(t('desktop.api.agentGone'))
      return reviewFlag(ctx, req, a.id)
    }),
  ]
  return { routes }
}
