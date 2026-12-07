import { spawn as nodeSpawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import type { Agent } from '../agents/classify.ts'
import { logger } from '../core/log.ts'
import { conf } from '../core/paths.ts'
import type { DetachedSpawn } from '../core/proc.ts'
import { t } from '../core/text.ts'
import { tmuxOf } from '../core/tmux.ts'

const log = logger('tray')
const servers = tmuxOf({ log })

// `raise` asks the widget to bring Ghostty to the front, which only the
// panel can do. `layout` names the Ghostty window: its title carries it
// (ghostty/layout.conf's set-titles-string).
export type Shown = { ok: boolean; message: string; raise?: boolean; layout?: string }
export type Reachable = Pick<Agent, 'id' | 'title' | 'pane' | 'jobId'>
export type DesktopOptions = { electron?: string; app?: string; spawn?: DetachedSpawn }

// The desktop app as ./install.sh --desktop builds it, in this checkout.
// DOMINUS_DESKTOP_APP moves it, so tests never start the real one.
const DESKTOP = process.env.DOMINUS_DESKTOP_APP || join(conf('..'), 'desktop')
const ELECTRON = join(DESKTOP, 'node_modules', 'electron', 'dist', 'electron')

// Takes you to the agent: a tab is shown in its Ghostty window, and an agent
// with no tab (a background one) in the desktop app.
export async function go(a: Reachable, desktop: DesktopOptions = {}): Promise<Shown> {
  if (a.pane?.session) return goToTab(a, a.pane)
  if (!a.jobId) return { ok: false, message: t('tray.go.outside', { title: a.title }) }
  return openDesktop(t('tray.go.inDesktop', { title: a.title }), desktop)
}

// By session as well as window: a bare window id picks whichever session used
// it last.
async function goToTab(a: Reachable, pane: NonNullable<Reachable['pane']>): Promise<Shown> {
  const tab = await servers.tabs('select-window', '-t', `${pane.session}:${pane.window}`)
  if (!tab.ok) return { ok: false, message: t('tray.go.tabNotShown', { title: a.title, err: tab.err }) }
  log.info('went to tab', { id: a.id, window: pane.window, win: pane.win })
  return { ok: true, raise: true, layout: `layout-${pane.win}`, message: t('tray.go.inTab', { title: a.title }) }
}

// Starts the desktop app, or brings its window forward when it runs: it
// keeps one instance, and a second start hands over to it. Answers before
// the window shows.
export function openDesktop(message = t('tray.go.desktop'), { electron = ELECTRON, app = DESKTOP, spawn = nodeSpawn }: DesktopOptions = {}): Shown {
  if (!existsSync(electron)) return { ok: false, message: t('tray.go.noDesktop') }
  const child = spawn(electron, [app], { detached: true, stdio: 'ignore' })
  child.on('error', err => log.error('desktop not started', { cmd: [electron, app], err }))
  child.unref()
  log.info('desktop opened', { cmd: [electron, app] })
  return { ok: true, message }
}
