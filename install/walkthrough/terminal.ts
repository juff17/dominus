import { spawnSync } from 'node:child_process'
import { readlinkSync } from 'node:fs'
import { basename } from 'node:path'

import { logger } from '../../backend/core/log.ts'
import { parentOf } from '../../backend/core/procfs.ts'
import { type TerminalId, isTerminalId, onPath } from '../../backend/settings/apps.ts'

const log = logger('install')

export type Procs = {
  exe: (pid: number) => string
  parent: (pid: number) => number
  tmuxClient: () => number | null
  find: (cmd: string) => string
}

const LAUNCHERS: Record<string, TerminalId> = { 'gnome-terminal-server': 'gnome-terminal', 'wezterm-gui': 'wezterm', footclient: 'foot' }
const MAX_HOPS = 64

const exeOf = (pid: number): string => {
  try {
    return readlinkSync(`/proc/${pid}/exe`)
  } catch (err) {
    log.debug('program behind a process unreadable', { pid, err })
    return ''
  }
}

function tmuxClientOf(env: NodeJS.ProcessEnv): number | null {
  const socket = env.TMUX?.split(',')[0]
  if (!socket) return null
  const target = env.TMUX_PANE ? ['-t', env.TMUX_PANE] : []
  const r = spawnSync('tmux', ['-S', socket, 'display-message', '-p', ...target, '#{client_pid}'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })
  const pid = Number(r.stdout?.trim())
  return r.status === 0 && Number.isInteger(pid) && pid > 1 ? pid : null
}

const liveProcs = (env: NodeJS.ProcessEnv = process.env): Procs => ({ exe: exeOf, parent: parentOf, tmuxClient: () => tmuxClientOf(env), find: cmd => onPath(cmd) })

export function detectTerminal(env: NodeJS.ProcessEnv = process.env, procs: Procs = liveProcs(env), start = process.pid): TerminalId | null {
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null
  let pid = start
  let jumped = false
  for (let hop = 0; pid > 1 && hop < MAX_HOPS; hop++) {
    const name = basename(procs.exe(pid))
    if (name.startsWith('sshd')) return null
    if (name === 'tmux' && !jumped) {
      const client = procs.tmuxClient()
      if (!client) return null
      jumped = true
      pid = client
      continue
    }
    const launcher = LAUNCHERS[name] ?? (isTerminalId(name) ? name : null)
    if (launcher && procs.find(launcher)) return launcher
    pid = procs.parent(pid)
  }
  return null
}
