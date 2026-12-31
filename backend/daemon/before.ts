import { setTimeout as sleep } from 'node:timers/promises'
import { signaled } from '../agents/lifetime.ts'
import { readProposals, runningNow } from '../agents/proposals.ts'
import { type Sender, sender } from '../agents/sending.ts'
import { rec } from '../core/json.ts'
import { logger } from '../core/log.ts'
import { alivePid, ofProcess, readCmdline } from '../core/procfs.ts'
import { t } from '../core/text.ts'
import { isInDatabase } from '../services/data/public.ts'
import { refusing } from './refuse.ts'

const log = logger('dominusd')
const LOOK_EVERY_MS = 100
const MOST_MS = 190_000
const KILLED_MS = 5000

export function isDominusd(pid: number): boolean {
  return alivePid(pid) && (ofProcess(pid, p => readCmdline(p))?.includes('daemon/dominusd.ts') ?? false)
}

const isStill = (who: Sender): boolean => isDominusd(who.pid) && runningNow(who)

const sendersInFiles = (): Sender[] =>
  isInDatabase()
    ? []
    : readProposals().flatMap(p => {
        const { pid, start } = 'running' in p ? rec(p.running) : {}
        return typeof pid === 'number' ? [{ pid, start }] : []
      })

export const stillSending = (): Sender | undefined => [sender() ?? [], sendersInFiles()].flat().find(who => who.pid !== process.pid && isStill(who))

async function gone(who: Sender, mostMs: number): Promise<boolean> {
  const end = performance.now() + mostMs
  while (isStill(who) && performance.now() < end) {
    // ast-grep-ignore: await-in-loop
    await sleep(LOOK_EVERY_MS)
  }
  return !isStill(who)
}

type Listen = (server: ReturnType<typeof refusing>) => Promise<void>

export async function waitFor(who: Sender, listen: Listen, mostMs = MOST_MS): Promise<void> {
  const started = performance.now()
  const ms = (): number => Math.round(performance.now() - started)
  const { pid } = who
  log.info('waiting for the one before', { pid })
  const server = refusing(t('data.why.busy'))
  await listen(server)
  if (!(await gone(who, mostMs))) {
    log.error('the one before never ended, so it is killed', { pid, ms: ms() })
    signaled(pid, 'SIGKILL')
    if (!(await gone(who, KILLED_MS))) log.error('the one before is still there', { pid, ms: ms() })
  }
  const closed = new Promise<void>(resolve => server.close(() => resolve()))
  server.closeAllConnections()
  await closed
  log.info('waited for the one before', { pid, ms: ms() })
}
