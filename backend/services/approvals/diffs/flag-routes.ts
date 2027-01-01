import type { Known } from '../../../agents/owner.ts'
import { errorMessage } from '../../../core/log.ts'
import { FLAGS, VIEWED } from '../../../core/paths.ts'
import { t } from '../../../core/text.ts'
import { type Git, gitAsync } from './diff.ts'
import { checkOf, findWeakened, markFlag, saveCheck, sigsOf, takeCheck, worktreeLines } from './flags.ts'
import type { Context } from '../../../server/context.ts'
import { Problem, conflict } from '../../../server/http.ts'
import { serving } from '../../../server/serve.ts'
import { DIFF_API } from './api.ts'
import type { Part } from '../../../server/module.ts'
import { isFlagsOn, ownFiles } from './flag-review.ts'

const serve = serving(DIFF_API)

export function reviewFlag(ctx: Context, of: Known, { flagId, isOn }: { flagId: string; isOn: boolean }, more: { proposal?: string } = {}): void {
  if (!markFlag(VIEWED, of, checkOf(FLAGS, of), flagId, isOn)) throw conflict('flag-gone', t('desktop.api.flagGone'))
  ctx.changed('flags', of.id)
  ctx.log.info('flag reviewed', { id: of.id, ...more, flag: flagId, reviewed: isOn })
}

export function flagRoutes(ctx: Context, git: Git = gitAsync): Part {
  const routes = [
    serve('PUT /v1/flags', async ({ caller: a, body, answer }) => {
      if (!isFlagsOn()) throw conflict('flags-off', t('desktop.api.flagsOff'))
      if (!a.cwd) throw new Problem(422, 'not-a-repo', t('desktop.api.noFolderOf', { title: a.title }))
      const cwd = body.worktree || a.cwd
      const own = await ownFiles(git, cwd)
      const { root, paths } = own
      const files = await sigsOf(root, paths)
      const taken = await takeCheck(body, new Set(paths), worktreeLines(root))
      const found = await findWeakened(git, own, worktreeLines(root)).catch((err: unknown) => {
        throw new Problem(422, 'git-failed', errorMessage(err))
      })
      saveCheck(FLAGS, a.id, { at: Date.now(), files, flags: [...taken.flags, ...found] })
      ctx.log.info('review flagged', { id: a.id, files: paths.length, flags: taken.flags.length, found: found.length, ignored: taken.ignored.length })
      ctx.changed('flags', a.id)
      ctx.publish()
      return answer(200, { files: paths.length, flags: taken.flags.length, ignored: taken.ignored, added: found.map(f => `${f.path}${f.start ? `:${f.start}` : ''}: ${f.why}`) })
    }),
  ]
  return { routes }
}
