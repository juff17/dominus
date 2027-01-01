import { type Git, git } from '../../../core/git.ts'
import { deleteRest, removalsDir } from '../../../agents/remove-worktree.ts'
import { errFields, settings } from '../../../agents/watching/shared.ts'
import { type MergedPr, cleanBabysitWorktree, worktreeLine } from '../merge-cleanup.ts'
import type { Logger } from '../../../core/log.ts'

export type CleanupArgs = {
  pr: MergedPr
  notesFile: string
  note: (title: string, message: string) => void
  log: Logger
  git?: Git
}

export async function cleanedWorktree(a: CleanupArgs): Promise<string> {
  try {
    const outcome = await cleanBabysitWorktree(a.pr, a.notesFile, {
      settings,
      git: a.git ?? git,
      removals: removalsDir(),
      note: a.note,
      log: a.log,
    })
    const err = outcome.kind === 'removed' && outcome.rest ? await deleteRest(outcome.rest, a.log) : ''
    const line = worktreeLine(err && outcome.kind === 'removed' ? { kind: 'failed', worktree: outcome.worktree, err } : outcome)
    return line ? ` | ${line}` : ''
  } catch (err) {
    a.log.error('babysit worktree not cleaned', errFields(err))
    return ''
  }
}
