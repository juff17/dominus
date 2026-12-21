import { spawnSync } from 'node:child_process'
import { readlinkSync } from 'node:fs'
import { basename } from 'node:path'

import { logger } from '../../backend/core/log.ts'
import { parentOf } from '../../backend/core/procfs.ts'
import { TERMINALS, onPath } from '../../backend/settings/apps.ts'
import { terminalName } from '../../backend/settings/terminal.ts'

const log = logger('install')

export type Found = { path: string; name: string }

export type Procs = {
  exe: (pid: number) => string
  parent: (pid: number) => number
  tmuxClient: () => number | null
  find: (cmd: string) => string
}

const LAUNCHERS: Record<string, string> = { 'gnome-terminal-server': 'gnome-terminal', 'wezterm-gui': 'wezterm' }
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

export const liveProcs = (env: NodeJS.ProcessEnv = process.env): Procs => ({ exe: exeOf, parent: parentOf, tmuxClient: () => tmuxClientOf(env), find: cmd => onPath(cmd) })

export function detectTerminal(env: NodeJS.ProcessEnv = process.env, procs: Procs = liveProcs(env), start = process.pid): Found | null {
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null
  let pid = start
  let jumped = false
  for (let hop = 0; pid > 1 && hop < MAX_HOPS; hop++) {
    const exe = procs.exe(pid)
    const name = basename(exe)
    if (name.startsWith('sshd')) return null
    if (name === 'tmux' && !jumped) {
      const client = procs.tmuxClient()
      if (!client) return null
      jumped = true
      pid = client
      continue
    }
    const launcher = LAUNCHERS[name] ?? (name in TERMINALS ? name : '')
    if (launcher) {
      const path = procs.find(launcher) || (launcher === name ? exe : '')
      if (path) return { path, name: terminalName(path) }
    }
    pid = procs.parent(pid)
  }
  return null
}
