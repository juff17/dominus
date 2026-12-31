import { type FSWatcher, statSync, watch } from 'node:fs'
import { logger, warnOnce } from './log.ts'

const log = logger('watch')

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

export type PathWatch = { look: () => void; isOn: () => boolean; stop: () => void }

export function watchPath(path: string, onChange: () => void): PathWatch {
  let watcher: FSWatcher | null = null
  let watched = ''
  const close = () => {
    watcher?.close()
    watcher = null
    watched = ''
  }
  const look = () => {
    try {
      const st = statSync(path, { throwIfNoEntry: false })
      const at = st ? `${st.ino}:${st.birthtimeMs}` : ''
      if (at === watched) return
      close()
      if (!at) return
      watcher = watch(path, { persistent: false }, onChange)
      watched = at
      watcher.on('error', err => {
        warnOnce(log, 'watch failed', err, { path })
        close()
      })
      onChange()
    } catch (err) {
      warnOnce(log, 'path not watched', err, { path })
      close()
    }
  }
  look()
  return { look, isOn: () => watcher !== null, stop: close }
}
