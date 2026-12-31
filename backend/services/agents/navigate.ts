import { spawn as nodeSpawn } from 'node:child_process'

import type { Agent } from '../../agents/classify.ts'
import { errorMessage, logger } from '../../core/log.ts'
import { t } from '../../core/text.ts'
import { load } from '../../settings/settings.ts'
import { type Terminal, terminalOf } from '../../settings/terminal.ts'

const log = logger('tray')

export type Shown = { ok: boolean; message: string }
export type Reachable = Pick<Agent, 'id' | 'title'>

type Started = { on(event: 'spawn', fn: () => void): unknown; on(event: 'error', fn: (err: Error) => void): unknown; unref(): void }
type TerminalSpawn = (cmd: string, args: string[], opts: { cwd: string; detached: true; stdio: 'ignore' }) => Started

export type ShowOptions = {
  argv: string[] | null
  cwd: string
  terminal?: Terminal
  spawn?: TerminalSpawn
}

export async function go(a: Reachable, { argv, cwd, terminal = terminalOf(load()), spawn = nodeSpawn }: ShowOptions): Promise<Shown> {
  if (!argv) return { ok: false, message: t('tray.go.outside', { title: a.title }) }
  return openTerminal(a, terminal, argv, cwd, spawn)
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
