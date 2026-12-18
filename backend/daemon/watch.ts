import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Level, errCode, logger } from '../core/log.ts'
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

export function ticker(step: () => Promise<void>): { stop: () => void; ended: Promise<void> } {
  let stopped = false
  let wake = () => {}
  const ended = (async () => {
    while (!stopped) {
      await step()
      if (stopped) break
      await new Promise<void>(resolve => {
        const t = setTimeout(resolve, TICK_MS)
        wake = () => {
          clearTimeout(t)
          resolve()
        }
      })
    }
  })()
  return {
    stop: () => {
      stopped = true
      wake()
    },
    ended,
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
