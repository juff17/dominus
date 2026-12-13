import { runSync } from '../../core/proc.ts'
import { errFields, settings } from './shared.ts'
import { type Git, type MergedPr, cleanBabysitWorktree, worktreeLine } from '../merge-cleanup.ts'
import type { Logger } from '../../core/log.ts'

const GIT_MS = 30_000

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
      git: a.git ?? (args => runSync(['git', ...args], { timeout: GIT_MS })),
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
