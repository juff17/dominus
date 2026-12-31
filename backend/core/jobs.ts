import { Level, type Logger, errorMessage } from './log.ts'

const REPEAT_ERROR_MS = 60_000

export type Job = {
  name: string
  everyMs: number
  firstMs?: number
  isRested?: boolean
  wakeOn?: readonly string[]
  run: () => unknown
}

export type JobRunner = {
  start: () => void
  wake: (event: string) => void
  stop: (limitMs: number) => Promise<string[]>
}

type Row = { name: string; isWokenBy: (event: string) => boolean; start: () => void; wake: () => void; stop: () => void; running: () => Promise<void> | null }

type JobLog = Pick<Logger, 'enabled' | 'debug' | 'warn' | 'error'>

function reporter(name: string, log: JobLog): (work: () => unknown) => Promise<void> {
  let last = { err: '', at: Number.NEGATIVE_INFINITY }
  return async work => {
    const isTold = log.enabled(Level.Debug)
    const started = performance.now()
    if (isTold) log.debug('job started', { id: name })
    try {
      await work()
      last = { err: '', at: Number.NEGATIVE_INFINITY }
      if (isTold) log.debug('job ended', { id: name, ms: Math.round(performance.now() - started) })
    } catch (err) {
      const now = performance.now()
      const fields = { id: name, ms: Math.round(now - started), err }
      const text = errorMessage(err)
      if (text === last.err && now - last.at < REPEAT_ERROR_MS) return log.debug('job failed', fields)
      last = { err: text, at: now }
      log.error('job failed', fields)
    }
  }
}

function rowOf(job: Job, log: JobLog): Row {
  const report = reporter(job.name, log)
  let running: Promise<void> | null = null
  let isAsked = false
  let isStopped = false
  let mayRunAt = 0
  let beat: NodeJS.Timeout | undefined
  let next: NodeJS.Timeout | undefined

  const after = (ms: number): void => {
    clearTimeout(next)
    next = setTimeout(go, Math.max(0, ms)).unref()
  }
  const hurry = (): void => after(mayRunAt - performance.now())

  function ended(started: number): void {
    running = null
    if (isStopped) return
    const now = performance.now()
    mayRunAt = now + Math.min(job.everyMs, now - started)
    if (isAsked) hurry()
    else if (job.isRested) after(job.everyMs)
  }

  function go(): void {
    if (isStopped || running) return
    isAsked = false
    clearTimeout(next)
    const started = performance.now()
    running = report(job.run)
    void running.then(() => ended(started))
  }

  return {
    name: job.name,
    isWokenBy: event => job.wakeOn?.includes(event) ?? false,
    start: () => {
      if (job.isRested) return go()
      beat = setInterval(go, job.everyMs).unref()
      if (job.firstMs !== undefined) after(job.firstMs)
    },
    wake: () => {
      if (isStopped || isAsked) return
      isAsked = true
      if (!running) hurry()
    },
    stop: () => {
      isStopped = true
      clearInterval(beat)
      clearTimeout(next)
    },
    running: () => running,
  }
}

export function jobRunner(jobs: readonly Job[], log: JobLog): JobRunner {
  const twice = jobs.find((j, i) => jobs.findIndex(x => x.name === j.name) !== i)
  if (twice) throw new Error(`Two jobs are called ${twice.name}`)
  const rows = jobs.map(j => rowOf(j, log))
  return {
    start: () => {
      for (const r of rows) r.start()
    },
    wake: event => {
      for (const r of rows) if (r.isWokenBy(event)) r.wake()
    },
    stop: async limitMs => {
      for (const r of rows) r.stop()
      const { promise: isUp, resolve } = Promise.withResolvers<void>()
      const limit = setTimeout(resolve, limitMs)
      await Promise.race([isUp, Promise.all(rows.map(r => r.running()))])
      clearTimeout(limit)
      const left = rows.filter(r => r.running()).map(r => r.name)
      if (left.length) log.warn('jobs still running', { jobs: left, ms: limitMs })
      return left
    },
  }
}
