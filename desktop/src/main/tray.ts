import { type Logger, errorMessage } from '../../../backend/core/log.ts'
import { type Runner, run as realRun } from '../../../backend/core/proc.ts'

const WATCHER = 'org.kde.StatusNotifierWatcher'

export async function hasTrayHost(run: Runner = realRun): Promise<boolean> {
  const get = ['--method', 'org.freedesktop.DBus.Properties.Get', WATCHER, 'IsStatusNotifierHostRegistered']
  const r = await run(['gdbus', 'call', '--session', '--dest', WATCHER, '--object-path', '/StatusNotifierWatcher', ...get], { timeout: 2000 })
  return r.ok && r.out.includes('true')
}

type Icon = { destroy: () => void; mark: (isMarked: boolean) => void }
type Deps = {
  make: () => Icon
  isOn: () => boolean
  hasHost: () => Promise<boolean>
  log: Pick<Logger, 'info' | 'warn'>
}

export function trayHolder({ make, isOn, hasHost, log }: Deps) {
  let icon: Icon | null = null
  let hadHost = Promise.resolve(false)
  let isMarked = false

  function add(): void {
    hadHost = hasHost()
    try {
      icon = make()
      if (isMarked) icon.mark(true)
      log.info('tray icon added', {})
    } catch (err) {
      log.warn('tray icon not added', { err: errorMessage(err) })
    }
  }

  function remove(): void {
    icon?.destroy()
    icon = null
  }

  return {
    mark(isWaiting: boolean): void {
      if (isWaiting === isMarked) return
      isMarked = isWaiting
      icon?.mark(isMarked)
      log.info('tray dot changed', { on: isMarked })
    },
    sync(): boolean {
      if (isOn()) {
        if (!icon) add()
        return false
      }
      if (!icon) return false
      remove()
      log.info('tray icon removed', {})
      return true
    },
    async keepsRunning(): Promise<boolean> {
      if (!isOn() || !(await hasHost())) return false
      if (!(await hadHost)) {
        remove()
        add()
      }
      return icon !== null
    },
  }
}
