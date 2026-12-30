import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { errCode, logger, warnOnce } from './log.ts'

const log = logger('watch')

export const statFields = (stat: string): string[] => stat.slice(stat.lastIndexOf(')') + 2).split(' ')
export const procStart = (stat: string): string => statFields(stat)[19]
export const parentPid = (stat: string): number => Number(statFields(stat)[1])

export const readStat = (pid: number | string, dir = '/proc'): string => readFileSync(join(dir, String(pid), 'stat'), 'utf8')
export const programOf = (stat: string): string => stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
export const argvOf = (pid: number | string, dir = '/proc'): string[] => readFileSync(join(dir, String(pid), 'cmdline'), 'utf8').split('\0')
export const TICKS_PER_S = 100
export const startedAt = (stat: string, now: number, uptime = readFileSync('/proc/uptime', 'utf8')): number => Math.round(now - (Number.parseFloat(uptime) - Number(procStart(stat)) / TICKS_PER_S) * 1000)
export const readCmdline = (pid: number | string, dir = '/proc'): string => readFileSync(join(dir, String(pid), 'cmdline'), 'utf8').replaceAll('\0', ' ')

export const isGone = (err: unknown): boolean => errCode(err) === 'ENOENT' || errCode(err) === 'ESRCH'

export function ofProcess<T>(pid: number, read: (pid: number) => T): T | undefined {
  try {
    return read(pid)
  } catch (err) {
    if (!isGone(err)) warnOnce(log, 'process unreadable', err, { id: pid })
    return undefined
  }
}

export const parentOf = (pid: number): number => ofProcess(pid, p => parentPid(readStat(p))) ?? 0

export type Proc = { pid: number; ppid: number; pgid: number; start: number; cmdline: string }

function eachProc<T>(read: (pid: string) => T, onError: (pid: string, err: unknown) => void, dir = '/proc'): T[] {
  const list: T[] = []
  for (const pid of readdirSync(dir)) {
    if (!/^\d+$/.test(pid)) continue
    try {
      list.push(read(pid))
    } catch (err) {
      if (!isGone(err)) onError(pid, err)
    }
  }
  return list
}

const procOf = (pid: string, f: string[], dir: string): Proc => ({ pid: Number(pid), ppid: Number(f[1]), pgid: Number(f[2]), start: Number(f[19]), cmdline: readCmdline(pid, dir) })

const eachStat = <T>(read: (pid: string, f: string[]) => T, dir: string): T[] =>
  eachProc(pid => read(pid, statFields(readStat(pid, dir))), (_, err) => {
    throw err
  }, dir)

export const processes = (dir = '/proc'): Proc[] => eachStat((pid, f) => procOf(pid, f, dir), dir)

export type TimedProc = Proc & { own: number; reaped: number }
export const timedProcesses = (dir = '/proc'): TimedProc[] =>
  eachStat((pid, f) => ({ ...procOf(pid, f, dir), own: Number(f[11]) + Number(f[12]), reaped: Number(f[13]) + Number(f[14]) }), dir)

export function scanProcs(dir = '/proc'): string[] | null {
  try {
    return eachProc(
      pid => readCmdline(pid, dir).trim(),
      (pid, err) => warnOnce(log, 'process command line unreadable', err, { pid: Number(pid) }),
      dir,
    )
  } catch (err) {
    warnOnce(log, 'process list unreadable', err, { path: dir })
    return null
  }
}

export const coreOf = (cmd: string | null | undefined): string => (cmd ?? '').replace(/\s*(2>&1|\|.*)\s*$/, '').trim()

export function aliveIn(procs: string[] | null, cmd: string): boolean | null {
  if (!procs) return null
  const core = coreOf(cmd)
  if (!core) return null
  const forms = [core, `eval '${core.replaceAll("'", `'"'"'`)}`, core.replace(/'([^']*)'|"([^"]*)"/g, (_m, a: string | undefined, b: string | undefined) => a ?? b ?? '')]
  return procs.some(p => forms.some(f => p.includes(f)))
}

export function alivePid(pid: number | undefined): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return errCode(err) === 'EPERM'
  }
}
