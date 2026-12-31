import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { errCode, logger, warnOnce } from '../core/log.ts'

const log = logger('watch')
const CLAIM_EVERY_MS = 100

export function claim(pidFile: string, pid: number, alivePid: (pid: number) => boolean): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(pidFile, 'wx')
      writeFileSync(fd, String(pid))
      closeSync(fd)
      return true
    } catch (err) {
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

export async function claimSoon(claimNow: () => boolean, isServing: () => Promise<boolean>, waitMs: number): Promise<boolean> {
  const end = Date.now() + waitMs
  while (!claimNow()) {
    // ast-grep-ignore: await-in-loop
    if (Date.now() >= end || (await isServing())) return false
    // ast-grep-ignore: await-in-loop
    await sleep(CLAIM_EVERY_MS)
  }
  return true
}

export function holds(pidFile: string, pid: number, alivePid: (pid: number) => boolean): boolean {
  try {
    return Number(readFileSync(pidFile, 'utf8')) === pid
  } catch (err) {
    if (errCode(err) === 'ENOENT') return claim(pidFile, pid, alivePid)
    warnOnce(log, 'pid file unreadable', err, { path: pidFile })
    return true
  }
}

export function signaled(pid: number, signal: 'SIGTERM' | 'SIGKILL'): boolean {
  try {
    process.kill(pid, signal)
    return true
  } catch (err) {
    if (errCode(err) !== 'ESRCH') throw err
    log.debug('process already gone', { pid })
    return false
  }
}

export function release(pidFile: string, pid: number): void {
  try {
    if (Number(readFileSync(pidFile, 'utf8')) === pid) unlinkSync(pidFile)
  } catch (err) {
    warnOnce(log, 'pid file not released', err, { path: pidFile })
  }
}
