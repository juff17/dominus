// agentd's lifetime: the pid file that keeps it to one copy, and the
// clients whose registration keeps it running.

import { closeSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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

// A client is a process, named by its pid in clients/, or the tray widget,
// which can't stay registered as a process: it touches clients/tray each
// time it asks for a snapshot (tray.ts), so a fresh file counts.
export const TRAY_FRESH_MS = 15000

function clientAlive(dir: string, name: string, alivePid: (pid: number) => boolean, now: number): boolean {
  const path = join(dir, name)
  if (!/^\d+$/.test(name)) {
    try {
      return now - statSync(path).mtimeMs < TRAY_FRESH_MS
    } catch (err) {
      warnOnce(log, 'client file unreadable', err, { path })
      return false
    }
  }
  if (alivePid(Number(name))) return true
  try {
    unlinkSync(path)
  } catch (err) {
    warnOnce(log, 'dead client file not removed', err, { path })
  }
  return false
}

export function clientsAlive(dir: string, alivePid: (pid: number) => boolean, now = Date.now()): boolean {
  try {
    return readdirSync(dir).some(name => clientAlive(dir, name, alivePid, now))
  } catch (err) {
    warnOnce(log, 'clients folder unreadable', err, { path: dir })
    return false
  }
}
