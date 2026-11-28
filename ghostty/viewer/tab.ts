// What the viewer's modes watch besides their own files: the tab session
// touches TAB_CHANGED when its active tab changes (tmux.conf).

import { type FSWatcher, watch as fsWatch } from 'node:fs'
import { basename, dirname } from 'node:path'

import { type Logger, errorMessage } from '../core/log.ts'
import { TAB_CHANGED } from '../core/paths.ts'

// A watcher that fails later (the folder removed, inotify out of watches)
// is closed and made again every REWATCH_MS until that works, and fn hears ''
// then, for the change it may have missed.
const REWATCH_MS = 5000

export type WatchOptions = { rewatchMs?: number; watch?: (folder: string, fn: (event: string, name: string | null) => void) => FSWatcher }

// fn with the name of each file in `folder` that changes. A folder that isn't
// there yet is logged and left: the mode's own refresh catches up.
export function watchFolder(folder: string, fn: (name: string) => void, log: Pick<Logger, 'warn'>, o: WatchOptions = {}): void {
  const { rewatchMs = REWATCH_MS, watch = fsWatch } = o
  const start = (again: boolean): void => {
    let w: FSWatcher
    try {
      w = watch(folder, (_, changed) => {
        if (changed) fn(changed)
      })
    } catch (err) {
      if (!again) log.warn('not watching a folder', { path: folder, err: errorMessage(err) })
      else setTimeout(() => start(true), rewatchMs).unref()
      return
    }
    if (again) fn('')
    w.on('error', err => {
      log.warn('folder watch failed', { path: folder, err: errorMessage(err) })
      w.close()
      setTimeout(() => start(true), rewatchMs).unref()
    })
  }
  start(false)
}

// fn each time `name` in `folder` changes, and once after a watch that
// failed is made again ('' is that catch-up).
export function watchName(folder: string, name: string, fn: () => void, log: Pick<Logger, 'warn'>): void {
  watchFolder(folder, changed => {
    if (changed === name || changed === '') fn()
  }, log)
}

// Outside the layout there's no such folder, and nothing changes tabs.
export const onTabChanged = (fn: () => void, log: Pick<Logger, 'warn'>): void => watchName(dirname(TAB_CHANGED), basename(TAB_CHANGED), fn, log)
