import { type FSWatcher, readFileSync, statSync, watch } from 'node:fs'
import { join } from 'node:path'
import { Level, errCode, logger, warnOnce } from '../core/log.ts'
import { RUN } from '../core/paths.ts'
import { alivePid, readCmdline } from '../core/procfs.ts'
import { type Agentd, TICK_MS } from '../agents/tick.ts'

const log = logger('watch')

const REPEAT_ERROR_MS = 60_000

export function stepper(agentd: Agentd): () => Promise<void> {
  let lastFailure = { err: '', at: 0 }
  return async () => {
    const started = performance.now()
    try {
      const agents = await agentd.step()
      lastFailure = { err: '', at: 0 }
      if (log.enabled(Level.Debug)) log.debug('tick', { ms: Math.round(performance.now() - started), agents: agents.length })
    } catch (err) {
      const fields = { ms: Math.round(performance.now() - started), err }
      const text = String(err instanceof Error ? err.message : err)
      if (text === lastFailure.err && Date.now() - lastFailure.at < REPEAT_ERROR_MS) return log.debug('tick failed', fields)
      lastFailure = { err: text, at: Date.now() }
      log.error('tick failed', fields)
    }
  }
}

export type Ticker = { poke: () => void; stop: () => void; ended: Promise<void> }

export function ticker(step: () => Promise<void>, everyMs = TICK_MS): Ticker {
  let stopped = false
  let isAsked = false
  let wake = () => {}
  let hurry = () => {}
  const ended = (async () => {
    while (!stopped) {
      isAsked = false
      hurry = () => {}
      const started = performance.now()
      await step()
      if (stopped) break
      const over = performance.now()
      const rest = Math.min(everyMs, over - started)
      await new Promise<void>(resolve => {
        let t = setTimeout(resolve, isAsked ? rest : everyMs)
        hurry = () => {
          clearTimeout(t)
          t = setTimeout(resolve, Math.max(0, over + rest - performance.now()))
        }
        wake = () => {
          clearTimeout(t)
          resolve()
        }
      })
    }
  })()
  return {
    poke: () => {
      if (isAsked) return
      isAsked = true
      hurry()
    },
    stop: () => {
      stopped = true
      wake()
    },
    ended,
  }
}

export const SOONEST_MS = 200

export type Capped = { ask: () => void; stop: () => void }

export function atMostEvery(ms: number, run: () => void): Capped {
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
