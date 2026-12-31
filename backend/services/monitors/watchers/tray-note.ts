import type { Logger } from '../../../core/log.ts'
import { errFields } from '../../../agents/watching/shared.ts'
import { type NoteMore, writeNote } from '../../workspace/public.ts'

export function trayNote(title: string, message: string, log: Logger, more: NoteMore = {}): boolean {
  try {
    writeNote(title, message, { session: process.env.CLAUDE_CODE_SESSION_ID ?? '', pane: process.env.TMUX_PANE ?? '', pid: process.pid, tmux: process.env.TMUX ?? '' }, more)
  } catch (err) {
    log.warn('note failed', { title, ...errFields(err) })
    return false
  }
  log.info('note written', { title })
  return true
}
