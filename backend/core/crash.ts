import type { Logger } from './log.ts'

type CrashSource = Pick<NodeJS.Process, 'on'>

export function logCrashes(log: Logger, on: CrashSource = process): void {
  on.on('uncaughtExceptionMonitor', (err: unknown, origin: string) => {
    const error = err instanceof Error ? err : new Error(String(err))
    log.error('crashed', { origin, err: error.message, stack: error.stack })
  })
}
