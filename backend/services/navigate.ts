import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import type { Agent } from '../agents/classify.ts'
import { logger } from '../core/log.ts'
import type { DetachedSpawn } from '../core/proc.ts'
import { t } from '../core/text.ts'
import { tmuxOf } from '../core/tmux.ts'

const log = logger('tray')
const servers = tmuxOf({ log })

export type Shown = { ok: boolean; message: string; raise?: boolean; layout?: string }
export type Reachable = Pick<Agent, 'id' | 'title' | 'pane' | 'jobId'>
export type DesktopOptions = { launcher?: string; spawn?: DetachedSpawn }

const LAUNCHER = process.env.DOMINUS_DESKTOP_APP || join(homedir(), '.local', 'share', 'dominus-desktop', 'dominus-desktop')

export async function go(a: Reachable, desktop: DesktopOptions = {}): Promise<Shown> {
  if (a.pane?.session) return goToTab(a, a.pane)
  if (!a.jobId) return { ok: false, message: t('tray.go.outside', { title: a.title }) }
  return openDesktop(t('tray.go.inDesktop', { title: a.title }), desktop)
}

async function goToTab(a: Reachable, pane: NonNullable<Reachable['pane']>): Promise<Shown> {
  const tab = await servers.tabs('select-window', '-t', `${pane.session}:${pane.window}`)
  if (!tab.ok) return { ok: false, message: t('tray.go.tabNotShown', { title: a.title, err: tab.err }) }
  log.info('went to tab', { id: a.id, window: pane.window, win: pane.win })
  return { ok: true, raise: true, layout: `layout-${pane.win}`, message: t('tray.go.inTab', { title: a.title }) }
}

export function openDesktop(message = t('tray.go.desktop'), { launcher = LAUNCHER, spawn = nodeSpawn }: DesktopOptions = {}): Shown {
  if (!existsSync(launcher)) return { ok: false, message: t('tray.go.noDesktop') }
  const child = spawn(launcher, [], { detached: true, stdio: 'ignore' })
  child.on('error', err => log.error('desktop not started', { cmd: [launcher], err }))
  child.unref()
  log.info('desktop opened', { cmd: [launcher] })
  return { ok: true, message }
}
