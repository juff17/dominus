// dominusd's pid file, which keeps it to one copy.

import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { errCode, logger, warnOnce } from '../core/log.ts'

const log = logger('agentd')

export function claim(pidFile: string, pid: number, alivePid: (pid: number) => boolean): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(pidFile, 'wx')
      writeFileSync(fd, String(pid))
      closeSync(fd)
      return true
    } catch (err) {
      // EEXIST is the usual case: some copy holds it, live or not.
      if (errCode(err) !== 'EEXIST') warnOnce(log, 'pid file not created', err, { path: pidFile })
      let held = 0
      let age = Number.POSITIVE_INFINITY
      try {
        held = Number(readFileSync(pidFile, 'utf8')) || 0
        age = Date.now() - statSync(pidFile).mtimeMs
      } catch (err) {
        warnOnce(log, 'pid file unreadable', err, { path: pidFile })
      }
      if (alivePid(held)) return false
      // Empty and new: another copy is between creating it and writing to it.
      if (!held && age < 2000) return false
      try {
        unlinkSync(pidFile)
      } catch (err) {
        warnOnce(log, 'stale pid file not removed', err, { path: pidFile })
      }
    }
  }
  return false
}

// Two copies that both found a stale file can both win claim(): the second
// removes the file the first just made, then makes its own. Checked each
// pass, so the one the file no longer names steps aside.
export function holds(pidFile: string, pid: number, alivePid: (pid: number) => boolean): boolean {
  try {
    return Number(readFileSync(pidFile, 'utf8')) === pid
  } catch (err) {
    if (errCode(err) === 'ENOENT') return claim(pidFile, pid, alivePid)
    // Unreadable says nothing about who holds it: keep running.
    warnOnce(log, 'pid file unreadable', err, { path: pidFile })
    return true
  }
}

export function release(pidFile: string, pid: number): void {
  try {
    if (Number(readFileSync(pidFile, 'utf8')) === pid) unlinkSync(pidFile)
  } catch (err) {
    warnOnce(log, 'pid file not released', err, { path: pidFile })
  }
}
