import { spawn as nodeSpawn } from 'node:child_process'

import type { Agent } from '../agents/classify.ts'
import { errorMessage, logger } from '../core/log.ts'
import { t } from '../core/text.ts'
import { tmuxOf } from '../core/tmux.ts'
import { load } from '../settings/settings.ts'
import { type Terminal, TerminalChoice, terminalOf } from '../settings/terminal.ts'

const log = logger('tray')
const servers = tmuxOf({ log })

export type Shown = { ok: boolean; message: string; raise?: boolean; layout?: string }
export type Reachable = Pick<Agent, 'id' | 'title' | 'pane' | 'jobId'>

type Started = { on(event: 'spawn', fn: () => void): unknown; on(event: 'error', fn: (err: Error) => void): unknown; unref(): void }
export type TerminalSpawn = (cmd: string, args: string[], opts: { cwd: string; detached: true; stdio: 'ignore' }) => Started

export type ShowOptions = {
  argv: string[] | null
  cwd: string
  terminal?: Terminal
  spawn?: TerminalSpawn
  attached?: (session: string) => Promise<boolean>
}

async function hasClient(session: string): Promise<boolean> {
  const r = await servers.probeTabs('list-clients', '-t', session, '-F', '#{client_name}')
  return r.ok && r.out.trim() !== ''
}

export async function go(a: Reachable, { argv, cwd, terminal = terminalOf(load()), spawn = nodeSpawn, attached = hasClient }: ShowOptions): Promise<Shown> {
  if (terminal.choice === TerminalChoice.Ghostty && a.pane?.session && (await attached(a.pane.session))) return goToTab(a, a.pane)
  if (!argv) return { ok: false, message: t('tray.go.outside', { title: a.title }) }
  return openTerminal(a, terminal, argv, cwd, spawn)
}

async function goToTab(a: Reachable, pane: NonNullable<Reachable['pane']>): Promise<Shown> {
  const tab = await servers.tabs('select-window', '-t', `${pane.session}:${pane.window}`)
  if (!tab.ok) return { ok: false, message: t('tray.go.tabNotShown', { title: a.title, err: tab.err }) }
  log.info('went to tab', { id: a.id, window: pane.window, win: pane.win })
  return { ok: true, raise: true, layout: `layout-${pane.win}`, message: t('tray.go.inTab', { title: a.title }) }
}

function openTerminal(a: Reachable, term: Terminal, argv: string[], cwd: string, spawn: TerminalSpawn): Promise<Shown> {
  const cmd = [term.path, ...term.args, ...argv]
  const failed = (err: string): Shown => {
    log.error('terminal not opened', { id: a.id, cmd, err })
    return { ok: false, message: t('tray.go.notOpened', { terminal: term.name, title: a.title, err }) }
  }
  if (term.problem) return Promise.resolve(failed(term.problem))
  return new Promise(resolve => {
    let child: Started
    try {
      child = spawn(term.path, [...term.args, ...argv], { cwd, detached: true, stdio: 'ignore' })
    } catch (err) {
      resolve(failed(errorMessage(err)))
      return
    }
    child.on('error', err => resolve(failed(err.message)))
    child.on('spawn', () => {
      child.unref()
      log.info('terminal opened', { id: a.id, cmd })
      resolve({ ok: true, message: t('tray.go.opened', { title: a.title, terminal: term.name }) })
    })
  })
}
