import { gitSync } from '../../../core/git.ts'
import { errFields, settings } from '../../../agents/watching/shared.ts'
import { type Git, type MergedPr, cleanBabysitWorktree, worktreeLine } from '../merge-cleanup.ts'
import type { Logger } from '../../../core/log.ts'

export type CleanupArgs = {
  pr: MergedPr
  notesFile: string
  note: (title: string, message: string) => void
  log: Logger
  git?: Git
}

export function cleanedWorktree(a: CleanupArgs): string {
  try {
    const outcome = cleanBabysitWorktree(a.pr, a.notesFile, {
      settings,
      git: a.git ?? gitSync,
      note: a.note,
      log: a.log,
    })
    const line = worktreeLine(outcome)
    return line ? ` | ${line}` : ''
  } catch (err) {
    a.log.error('babysit worktree not cleaned', errFields(err))
    return ''
  }
}
