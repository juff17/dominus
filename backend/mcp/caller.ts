import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runsHooked } from '../agents/coders/hooked.ts'
import { CLAUDE_DIR } from '../core/paths.ts'
import { ofProcess, parentOf, programOf, readStat } from '../core/procfs.ts'

const MOST_UP = 6

export type Look = { parentOf: (pid: number) => number; hasSession: (pid: number) => boolean }

const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh', 'fish'])

const programAt = (pid: number): string => programOf(ofProcess(pid, p => readStat(p)) ?? '')

const real: Look = {
  parentOf,
  hasSession: pid => existsSync(join(CLAUDE_DIR, 'sessions', `${pid}.json`)) || runsHooked(programAt(pid)),
}

export function claudePid(start = process.ppid, look: { parentOf: Look['parentOf']; programOf: (pid: number) => string } = { parentOf: real.parentOf, programOf: programAt }): number {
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
