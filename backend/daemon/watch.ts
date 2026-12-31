import { type FSWatcher, readFileSync, statSync, watch } from 'node:fs'
import { join } from 'node:path'
import { errCode, logger, warnOnce } from '../core/log.ts'
import { RUN } from '../core/paths.ts'
import { alivePid, readCmdline } from '../core/procfs.ts'

const log = logger('watch')

const SOONEST_MS = 200
const WRITTEN_MS = 20

type Capped = { ask: () => void; stop: () => void }

function atMostEvery(ms: number, run: () => void): Capped {
  let last = Number.NEGATIVE_INFINITY
  let timer: NodeJS.Timeout | undefined
  let stopped = false
  return {
    ask: () => {
      if (stopped) return
      timer ??= setTimeout(() => {
        timer = undefined
        last = performance.now()
        run()
      }, Math.max(0, last + ms - performance.now()))
    },
    stop: () => {
      stopped = true
      clearTimeout(timer)
    },
  }
}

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

export type FolderWatch = { look: () => void; stop: () => void }

export function watchFolder(dir: string, onChange: () => void): FolderWatch {
  let watcher: FSWatcher | null = null
  let watched = ''
  const close = () => {
    watcher?.close()
    watcher = null
    watched = ''
  }
  const look = () => {
    try {
      const st = statSync(dir, { throwIfNoEntry: false })
      const at = st ? `${st.ino}:${st.birthtimeMs}` : ''
      if (at === watched) return
      close()
      if (!at) return
      watcher = watch(dir, { persistent: false }, onChange)
      watched = at
      watcher.on('error', err => {
        warnOnce(log, 'folder watch failed', err, { path: dir })
        close()
      })
      onChange()
    } catch (err) {
      warnOnce(log, 'folder not watched', err, { path: dir })
      close()
    }
  }
  look()
  return { look, stop: close }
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
