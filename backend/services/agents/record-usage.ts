import { dirname, join } from 'node:path'

import { CONF, JOBS_SOCKET, STATE, TABS_SOCKET, realOf } from '../../core/paths.ts'
import { memoryOf } from '../../core/proc-usage.ts'
import { timedProcesses } from '../../core/procfs.ts'
import { usageRecorder } from './usage.ts'
import type { Context } from '../../server/context.ts'
import type { Job } from '../../core/jobs.ts'
import type { Module } from '../../server/module.ts'

const EVERY_MS = 5 * 60_000
const FIRST_MS = 10_000

export function isAppOf(root: string): (cmdline: string) => boolean {
  const pages = new Set([join(root, 'desktop'), join(root, 'desktop', 'app')].flatMap(p => [p, realOf(p)]))
  return cmdline => {
    const [program = '', page = ''] = cmdline.split(' ')
    return program.endsWith('/electron') && pages.has(page)
  }
}

export function recordUsage(ctx: Context): Partial<Module> {
  const isApp = isAppOf(dirname(CONF))
  const { record } = usageRecorder({
    dir: join(STATE, 'usage'),
    roots: () => ({ daemon: process.pid, isApp, sockets: [JOBS_SOCKET, TABS_SOCKET], agents: ctx.agents() }),
    processes: () => timedProcesses(),
    memoryOf: pid => memoryOf(pid),
    now: Date.now,
    awakeMs: () => performance.now(),
    log: ctx.log,
  })
  const jobs: Job[] = [
    { name: 'record usage', everyMs: EVERY_MS, firstMs: FIRST_MS, run: record },
  ]
  return { jobs }
}
