import type { Agentd } from '../agents/tick.ts'
import { waits } from '../core/api.ts'
import type { JobRunner } from '../core/jobs.ts'
import type { Logger } from '../core/log.ts'
import { t } from '../core/text.ts'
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
  engine: Pick<Engine, 'settled' | 'saveUnsaved' | 'underWay'>
  hub: Pick<Hub, 'settled' | 'closeStreams' | 'underWay'>
  requests: Requests
  runner: Pick<JobRunner, 'stop'>
  mcp: Pick<HttpMcp, 'drain' | 'close'>
  server: Closing
  watching: Pick<Agentd, 'stop' | 'clearTabs'>
  stopLooking: () => void
  markSending: () => void
  note: (title: string, message: string) => void
  closeData: () => void
  letGo: () => void
  exit: () => void
  log: Logger
  finishMs?: number
}

export type Stopping = {
  isStopping: () => boolean
  isEnding: () => boolean
  settled: () => Promise<void>
  stop: (reason: StopReason) => Promise<void>
  finish: (by: string) => Promise<void>
}

export function stopping({ engine, hub, requests, runner, mcp, server, watching, stopLooking, markSending, note, closeData, letGo, exit, log, finishMs = FINISH_MS }: Running): Stopping {
  let isStopping = false
  let isFinishing = false
  let isLate = false
  let isTold = false
  let end = Number.POSITIVE_INFINITY
  const left = (): number => {
    end = Math.min(end, performance.now() + finishMs)
    return Math.max(0, end - performance.now())
  }

  const settled = async (): Promise<void> => {
    await hub.settled()
    await engine.settled()
  }

  function tellCutOff(): void {
    const [approvals, actions, changes] = [engine.underWay(), hub.underWay(), requests.changes()]
    if (isTold || !(approvals.length + actions.length + changes.length)) return
    isTold = true
    log.error('work cut off', { approvals, actions, changes, ms: finishMs })
    const names = [...actions.filter(a => !approvals.includes(a.id)).map(a => (a.id ? `${a.action} ${a.id}` : a.action)), ...changes.filter(c => !waits(c))]
    if (!names.length) return
    try {
      note(t('api.cutOffTitle'), t('api.cutOff', { names: names.join(', ') }))
    } catch (err) {
      log.error('cut off work not noted', { err })
    }
  }

  async function lastWork(): Promise<void> {
    markSending()
    if (!(await within(left(), settled())) || isLate) tellCutOff()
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
      if (reason !== StopReason.Replaced) await watching.clearTabs()
      letGo()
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
    isLate = !isDone
    if (isDone) log.info('finished', { by, ms })
    else log.error('not finished in time', { by, ms })
    if (!isStopping) await stop(StopReason.Asked)
  }

  return { isStopping: () => isStopping, isEnding: () => isFinishing || isStopping, settled, stop, finish }
}
