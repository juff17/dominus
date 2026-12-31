import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { writeAtomic } from '../../../core/json.ts'
import { logger, warnOnce } from '../../../core/log.ts'
import { ofProcess } from '../../../core/procfs.ts'
import { isDict } from '../../../agents/watching/reply.ts'
import { type Held, type Sleep, errFields, sleepS, takeLock as takePidLock } from '../../../agents/watching/shared.ts'

const LOG = logger('watch_pr')
const ENTRIES = ['/services/monitors/watchers/watch-cli.ts', '/services/monitors/watchers/watch.ts', '/services/monitors/watchers/pr.ts', '/services/watchers/watch.ts', '/services/watchers/pr.ts']

const TAKEOVER_S = 10

const holderPath = (base: string): string => `${base}.lock-holder`

export function isWatcher(pid: number, session: string, readArgv: (pid: number) => string[] = p => readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0')): boolean {
  const argv = ofProcess(pid, readArgv) ?? []
  const named = argv.some(a => ENTRIES.some(e => a.endsWith(e)) || basename(a) === 'watch_pr.py')
  return named && (argv.includes(`--session=${session}`) || argv.some((a, i) => a === '--session' && argv[i + 1] === session))
}

export async function takeLock(base: string, session: string, sleep: Sleep = sleepS, waitS = TAKEOVER_S): Promise<Held | null> {
  const path = `${base}.lock`
  let lock = takePidLock(path)
  if (!lock) {
    let held: unknown
    try {
      held = JSON.parse(readFileSync(holderPath(base), 'utf8'))
    } catch (err) {
      warnOnce(LOG, 'lock holder unreadable', err, { path: holderPath(base) })
      held = {}
    }
    if (!isDict(held) || held.session !== session) return null
    lock = await takeOver(path, held.pid, session, sleep, waitS)
  }
  if (lock) {
    try {
      writeAtomic(holderPath(base), JSON.stringify({ session, pid: process.pid }))
    } catch (err) {
      LOG.warn('lock holder not written', { path: holderPath(base), ...errFields(err) })
    }
  }
  return lock
}

async function takeOver(path: string, pid: unknown, session: string, sleep: Sleep, waitS: number): Promise<Held | null> {
  if (typeof pid === 'number' && Number.isInteger(pid) && pid !== process.pid && isWatcher(pid, session)) {
    try {
      process.kill(pid, 'SIGTERM')
      LOG.info('old watcher stopped', { pid, session })
    } catch (err) {
      LOG.warn('old watcher not stopped', { pid, session, ...errFields(err) })
    }
  }
  const deadline = performance.now() + waitS * 1000
  while (performance.now() < deadline) {
    const lock = takePidLock(path)
    if (lock) return lock
    await sleep(0.2)
  }
  LOG.warn('old watcher kept the lock', { pid, session })
  return null
}
