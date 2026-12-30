import { dirname, join } from 'node:path'

import { errorMessage } from '../core/log.ts'
import { CONF, JOBS_SOCKET, STATE, TABS_SOCKET, realOf } from '../core/paths.ts'
import { memoryOf } from '../core/proc-usage.ts'
import { timedProcesses } from '../core/procfs.ts'
import { load as settings } from '../settings/settings.ts'
import { usageRecorder } from '../services/usage.ts'
import type { Context } from './context.ts'

const EVERY_MS = 5 * 60_000
const FIRST_MS = 10_000

export function isAppOf(root: string): (cmdline: string) => boolean {
  const pages = new Set([join(root, 'desktop'), join(root, 'desktop', 'app')].flatMap(p => [p, realOf(p)]))
  return cmdline => {
    const [program = '', page = ''] = cmdline.split(' ')
    return program.endsWith('/electron') && pages.has(page)
  }
}

export function openUsage(ctx: Context): void {
  const isApp = isAppOf(dirname(CONF))
  const dir = join(STATE, 'usage')
  const { record } = usageRecorder({
    dir,
    isOn: () => settings()['general.recordUsage'],
    roots: () => ({ daemon: process.pid, isApp, sockets: [JOBS_SOCKET, TABS_SOCKET], agents: ctx.agents() }),
    processes: () => timedProcesses(),
    memoryOf: pid => memoryOf(pid),
    now: Date.now,
    awakeMs: () => performance.now(),
    log: ctx.log,
  })
  const step = (): void => {
    record().catch((err: unknown) => ctx.log.error('usage not recorded', { path: dir, err: errorMessage(err) }))
  }
  setTimeout(step, FIRST_MS).unref()
  setInterval(step, EVERY_MS).unref()
}
