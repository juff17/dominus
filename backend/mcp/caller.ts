import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { CLAUDE_DIR } from '../core/paths.ts'
import { parentPid, readStat } from '../core/procfs.ts'

const MOST_UP = 6

export type Look = { parentOf: (pid: number) => number; hasSession: (pid: number) => boolean }

const real: Look = {
  parentOf: pid => {
    try {
      return parentPid(readStat(pid))
    } catch {
      return 0
    }
  },
  hasSession: pid => existsSync(join(CLAUDE_DIR, 'sessions', `${pid}.json`)),
}

const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'fish'])

function programOf(pid: number): string {
  try {
    const stat = readStat(pid)
    return stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
  } catch {
    return ''
  }
}

export function claudePid(start = process.ppid, look: { parentOf: Look['parentOf']; programOf: (pid: number) => string } = { parentOf: real.parentOf, programOf }): number {
  let pid = start
  for (let i = 0; i < MOST_UP && pid > 1; i++) {
    if (!SHELLS.has(look.programOf(pid))) return pid
    pid = look.parentOf(pid)
  }
  return start
}

export function callerPid(start = process.ppid, look: Look = real): number {
  let pid = start
  for (let i = 0; i < MOST_UP && pid > 1; i++) {
    if (look.hasSession(pid)) return pid
    pid = look.parentOf(pid)
  }
  return start
}
