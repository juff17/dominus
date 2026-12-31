import type { Agentd } from '../agents/tick.ts'
import type { JobRunner } from '../core/jobs.ts'
import type { Logger } from '../core/log.ts'
import { within } from '../core/within.ts'
import type { HttpMcp } from '../mcp/http.ts'
import type { Engine } from '../services/approvals/public.ts'
import type { Hub } from './context.ts'
import type { Requests } from './requests.ts'

export const FINISH_MS = 175_000
const JOBS_FINISH_MS = 10_000
const JOBS_STOP_MS = 3000
const MCP_DRAIN_MS = 2000
const REPLIES_MS = 5000

export const StopReason = { Asked: 'asked', Idle: 'idle', Replaced: 'replaced' } as const
export type StopReason = (typeof StopReason)[keyof typeof StopReason] | NodeJS.Signals

type Closing = { close: () => void; closeIdleConnections: () => void; closeAllConnections: () => void }

export type Running = {
  engine: Pick<Engine, 'settled' | 'saveUnsaved'>
  hub: Pick<Hub, 'settled' | 'closeStreams'>
  requests: Requests
  runner: Pick<JobRunner, 'stop'>
  mcp: Pick<HttpMcp, 'drain' | 'close'>
  server: Closing
  watching: Pick<Agentd, 'stop' | 'clearTabs'>
  stopLooking: () => void
  markSending: () => void
  closeData: () => void
  letGo: () => void
  exit: () => void
  log: Logger
  finishMs?: number
}

export type Stopping = {
  isStopping: () => boolean
  settled: () => Promise<void>
  stop: (reason: StopReason) => Promise<void>
  finish: (by: string) => Promise<void>
}

export function stopping({ engine, hub, requests, runner, mcp, server, watching, stopLooking, markSending, closeData, letGo, exit, log, finishMs = FINISH_MS }: Running): Stopping {
  let isStopping = false
  let isFinishing = false
  let end = Number.POSITIVE_INFINITY
  const left = (): number => {
    end = Math.min(end, performance.now() + finishMs)
    return Math.max(0, end - performance.now())
  }

  const settled = async (): Promise<void> => {
    await hub.settled()
    await engine.settled()
  }

  async function lastWork(): Promise<void> {
    markSending()
    if (!(await within(left(), settled()))) log.error('stopped before all was finished', { ms: finishMs })
    engine.saveUnsaved()
  }

  async function answerTheRest(): Promise<void> {
    hub.closeStreams()
    server.closeIdleConnections()
    if (!(await within(REPLIES_MS, requests.idle()))) log.warn('requests cut short', { ms: REPLIES_MS })
  }

  async function stop(reason: StopReason): Promise<void> {
    if (isStopping) {
      log.warn('stopped before tabs cleared', { pid: process.pid, reason })
      await lastWork()
      return exit()
    }
    isStopping = true
    markSending()
    stopLooking()
    const jobsStopped = runner.stop(JOBS_STOP_MS)
    await mcp.drain(MCP_DRAIN_MS)
    markSending()
    mcp.close()
    server.close()
    if (reason === StopReason.Asked || reason === StopReason.Idle) await answerTheRest()
    server.closeAllConnections()
    await jobsStopped
    markSending()
    watching.stop()
    if (reason === StopReason.Asked) {
      await lastWork()
      closeData()
      letGo()
    } else {
      if (reason !== StopReason.Replaced) {
        await watching.clearTabs()
        letGo()
      }
      await lastWork()
    }
    log.info('stopped', { pid: process.pid, reason })
    exit()
  }

  async function finish(by: string): Promise<void> {
    if (isFinishing || isStopping) return
    isFinishing = true
    const started = performance.now()
    log.info('finishing', { by })
    requests.refuseChanges()
    const work = async (): Promise<void> => {
      try {
        await runner.stop(JOBS_FINISH_MS)
        await requests.changesDone()
        await settled()
      } catch (err) {
        log.error('work ended badly', { by, err })
      }
    }
    const isDone = await within(left(), work())
    const ms = Math.round(performance.now() - started)
    if (isDone) log.info('finished', { by, ms })
    else log.error('not finished in time', { by, ms })
    if (!isStopping) await stop(StopReason.Asked)
  }

  return { isStopping: () => isStopping, settled, stop, finish }
}
