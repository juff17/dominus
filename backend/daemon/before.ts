import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { readProposals, runningNow } from '../agents/proposals.ts'
import { rec } from '../core/json.ts'
import { errCode, logger } from '../core/log.ts'
import { RUN } from '../core/paths.ts'
import { alivePid, ofProcess, readCmdline } from '../core/procfs.ts'
import { t } from '../core/text.ts'
import { isInDatabase } from '../services/data/public.ts'
import { refusing } from './refuse.ts'

export const SENDING = join(RUN, 'dominusd.sending')
const log = logger('dominusd')
const LOOK_EVERY_MS = 100
const MOST_MS = 190_000

export function isDominusd(pid: number): boolean {
  return alivePid(pid) && (ofProcess(pid, p => readCmdline(p))?.includes('daemon/dominusd.ts') ?? false)
}

function markedPid(): number {
  let text = ''
  try {
    text = readFileSync(SENDING, 'utf8')
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('sending mark unreadable', { path: SENDING, err })
  }
  return Number(text) || 0
}

const sendingFromFiles = (): number[] =>
  isInDatabase()
    ? []
    : readProposals().flatMap(p => {
        const running = 'running' in p ? rec(p.running) : {}
        return typeof running.pid === 'number' && runningNow(running) ? [running.pid] : []
      })

export const stillSending = (): number | undefined => [markedPid(), ...sendingFromFiles()].find(pid => pid > 0 && pid !== process.pid && isDominusd(pid))

export async function waitFor(pid: number, listen: (server: ReturnType<typeof refusing>) => Promise<void>): Promise<void> {
  const started = Date.now()
  log.info('waiting for the one before', { pid })
  const server = refusing(t('data.why.busy'))
  await listen(server)
  while (isDominusd(pid) && Date.now() - started < MOST_MS) {
    // ast-grep-ignore: await-in-loop
    await sleep(LOOK_EVERY_MS)
  }
  if (isDominusd(pid)) {
    log.error('the one before never ended, so it is killed', { pid, ms: Date.now() - started })
    process.kill(pid, 'SIGKILL')
  }
  const closed = new Promise<void>(resolve => server.close(() => resolve()))
  server.closeAllConnections()
  await closed
  log.info('the one before is gone', { pid, ms: Date.now() - started })
}
