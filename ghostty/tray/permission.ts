import type { Agent } from '../agents/classify.ts'
import { answerKey, permissionTool, promptShown, sessionWaiting } from '../agents/permission.ts'
import { logger } from '../core/log.ts'
import { CLAUDE_DIR } from '../core/paths.ts'
import { t } from '../core/text.ts'
import { tmuxOf } from '../core/tmux.ts'

const log = logger('tray')

// Presses 1 (Yes) or Esc (No) in the agent's pane, as agents/permission.ts
// allows.
export async function answer(a: Pick<Agent, 'id' | 'pid' | 'title' | 'cmd' | 'pane'>, allow: boolean): Promise<{ ok: boolean; message: string }> {
  if (!a.pane) return { ok: false, message: t('tray.permission.openToAnswer', { title: a.title }) }
  const pane = a.pane.pane
  const { tabs } = tmuxOf({ log: log.child({ id: a.id, pane }) })
  const { why } = await promptShown(tabs, pane, a.cmd, sessionWaiting(CLAUDE_DIR, a, log))
  if (why) return { ok: false, message: t('tray.permission.notShowing', { title: a.title }) }
  const sent = await tabs('send-keys', '-t', pane, answerKey(allow))
  if (!sent.ok) return { ok: false, message: t('tray.permission.notAnswered', { err: sent.err }) }
  return { ok: true, message: t(allow ? 'tray.permission.allowed' : 'tray.permission.denied', { what: permissionTool(a.cmd) }) }
}
