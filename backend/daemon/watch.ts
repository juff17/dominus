import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errCode, logger } from '../core/log.ts'
import { RUN } from '../core/paths.ts'
import { alivePid, readCmdline } from '../core/procfs.ts'
import { atMostEvery } from '../core/watching.ts'

const log = logger('watch')

const SOONEST_MS = 200
const WRITTEN_MS = 20

export type Refresh = { noticed: () => void; written: () => void; stop: () => void }

export function refresher({ publish, wake }: { publish: () => void; wake: () => void }): Refresh {
  const written = atMostEvery(WRITTEN_MS, publish)
  const noticed = atMostEvery(SOONEST_MS, () => {
    publish()
    wake()
  })
  return {
    noticed: noticed.ask,
    written: () => {
      written.ask()
      noticed.ask()
    },
    stop: () => {
      written.stop()
      noticed.stop()
    },
  }
}

export function retireAgentd(run = RUN): void {
  const pidFile = join(run, 'agentd.pid')
  let pid = 0
  try {
    pid = Number(readFileSync(pidFile, 'utf8'))
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('old agentd pid unreadable', { path: pidFile, err })
    return
  }
  if (!alivePid(pid)) return
  try {
    if (!readCmdline(pid).includes('agents/agentd.ts')) return
    process.kill(pid, 'SIGTERM')
    log.info('old agentd stopped', { pid })
  } catch (err) {
    log.warn('old agentd not stopped', { pid, err })
  }
}
