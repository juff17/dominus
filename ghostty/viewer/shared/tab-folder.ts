// The folder of a tab session's active pane, which Todo, Diff and Monitors'
// Logs view all start from.
//
// One behaviour for all three: tmux gets TAB_FOLDER_MS to answer, and when it
// fails, times out or answers nothing, the answer is `fallback`, the folder
// the caller would show anyway (the one shown before, or its own default).
// `failed` hears why, so a caller that polls can log it once rather than
// every second.

import type { Runner } from '../../core/proc.ts'
import { brief } from '../../core/plain.ts'
import { paneFolderArgs } from '../../core/tmux.ts'

export const TAB_FOLDER_MS = 3000

export type TabFolder = {
  run: Runner
  socket: string
  session: string
  fallback: string
  failed?: (why: { cmd: string[]; err: string; exit: number | null }) => void
  ok?: () => void
}

export async function tabFolder({ run, socket, session, fallback, failed, ok }: TabFolder): Promise<string> {
  if (!session) return fallback
  const cmd = ['tmux', '-L', socket, ...paneFolderArgs(session)]
  const r = await run(cmd, { timeout: TAB_FOLDER_MS })
  if (!r.ok) {
    failed?.({ cmd, err: brief(r.err, 160), exit: r.exit })
    return fallback
  }
  ok?.()
  return r.out.trim() || fallback
}

// The tab session of layout session layout-<n> is ghostty-<n>; '' for any
// other name.
export function tabSessionOf(layout: string): string {
  const n = /^layout-(\d+)$/.exec(layout)?.[1]
  return n ? `ghostty-${n}` : ''
}
