// Reading /proc: a process's stat fields, start time, parent, signals and
// argv, and one scan of every process for the watch's monitors and for stopping one.

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { errCode, logger, warnOnce } from './log.ts'

const log = logger('watch')

// The fields after a /proc/<pid>/stat's command name, which can hold spaces
// and parens, so it's cut at the last ')'. Index 1 is the parent pid, 2 the
// process group, 19 the start time (fields 4, 5 and 22 of the whole line).
export const statFields = (stat: string): string[] => stat.slice(stat.lastIndexOf(')') + 2).split(' ')
export const procStart = (stat: string): string => statFields(stat)[19]
export const parentPid = (stat: string): number => Number(statFields(stat)[1])

export const readStat = (pid: number | string, dir = '/proc'): string => readFileSync(join(dir, String(pid), 'stat'), 'utf8')
export const readStatus = (pid: number | string, dir = '/proc'): string => readFileSync(join(dir, String(pid), 'status'), 'utf8')
// Whether a /proc/<pid>/status says the process catches signal `n`: SigCgt
// is a mask in hex, bit n-1 for signal n.
export function catchesSignal(status: string, n: number): boolean {
  const caught = /^SigCgt:\s*([0-9a-f]+)/m.exec(status)
  return caught !== null && ((BigInt(`0x${caught[1]}`) >> BigInt(n - 1)) & 1n) === 1n
}
// A process's argv, its NULs as spaces.
export const readCmdline = (pid: number | string, dir = '/proc'): string => readFileSync(join(dir, String(pid), 'cmdline'), 'utf8').replaceAll('\0', ' ')

export type Proc = { pid: number; ppid: number; pgid: number; start: number; cmdline: string }

// What read(pid) gives for each process. One that ended between the listing
// and the read is skipped; another failure goes to onError, which may throw.
// Throws when the folder itself can't be listed.
function eachProc<T>(read: (pid: string) => T, onError: (pid: string, err: unknown) => void, dir = '/proc'): T[] {
  const list: T[] = []
  for (const pid of readdirSync(dir)) {
    if (!/^\d+$/.test(pid)) continue
    try {
      list.push(read(pid))
    } catch (err) {
      if (errCode(err) !== 'ENOENT' && errCode(err) !== 'ESRCH') onError(pid, err)
    }
  }
  return list
}

export function processes(dir = '/proc'): Proc[] {
  const read = (pid: string): Proc => {
    const f = statFields(readStat(pid, dir))
    return { pid: Number(pid), ppid: Number(f[1]), pgid: Number(f[2]), start: Number(f[19]), cmdline: readCmdline(pid, dir) }
  }
  return eachProc(read, (_, err) => {
    throw err
  }, dir)
}

// Every process's command line, for telling whether a monitor still runs;
// null when /proc can't be listed.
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

// A monitor's command without the redirect or pipe its tool added, which the
// process's own command line doesn't have.
export const coreOf = (cmd: string | null | undefined): string => (cmd ?? '').replace(/\s*(2>&1|\|.*)\s*$/, '').trim()

// null when it can't tell: no process scan, or nothing left to look for.
// The command as written is in no process when it quotes anything: its
// shell holds it as `eval '…'`, each ' written '"'"', and what it runs
// holds its words with the quotes gone. Either form counts.
export function aliveIn(procs: string[] | null, cmd: string): boolean | null {
  if (!procs) return null
  const core = coreOf(cmd)
  if (!core) return null
  const forms = [core, `eval '${core.replaceAll("'", `'"'"'`)}`, core.replace(/'([^']*)'|"([^"]*)"/g, (_m, a: string | undefined, b: string | undefined) => a ?? b ?? '')]
  return procs.some(p => forms.some(f => p.includes(f)))
}

// EPERM is a process that runs as someone else: alive, just not ours.
export function alivePid(pid: number | undefined): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return errCode(err) === 'EPERM'
  }
}
