import type { Socket } from 'node:net'
import { setImmediate as nextTurn } from 'node:timers/promises'
import type { Logger } from '../../core/log.ts'
import type { Runner } from '../../core/proc.ts'
import type { Streaming } from './watch/logs-stream.ts'

type StartStream = (cmd: readonly string[], onLine: (line: string) => void, breaks: 'newline') => Streaming

export type LogWorld = {
  run: Runner
  start: StartStream
  now: () => number
  log: Logger
  kubeconfig: () => string
  contexts: () => readonly string[]
  timing: LogTiming
}

export type LogTiming = { poll: number; quietAfter: number; quietPoll: number; steady: number; list: number; stalled: number; retry: number; retryMost: number; settle: number; settleMost: number; flush: number; linger: number; search: number }

export const TIMING: LogTiming = {
  poll: 10_000,
  quietAfter: 60_000,
  quietPoll: 30_000,
  steady: 90_000,
  list: 60_000,
  stalled: 3 * 60_000,
  retry: 2000,
  retryMost: 60_000,
  settle: 400,
  settleMost: 4000,
  flush: 150,
  linger: 10_000,
  search: 10_000,
}

export class LogProblem extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LogProblem'
  }
}

export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })
}

const QUIET_MS = 500
const DRAIN_MOST_MS = 10_000

async function quiet(out: Pick<Socket, 'bytesRead'>, signal: AbortSignal): Promise<void> {
  const until = performance.now() + DRAIN_MOST_MS
  for (let read = -1; read !== out.bytesRead && !signal.aborted && performance.now() < until; ) {
    read = out.bytesRead
    await pause(QUIET_MS, signal)
    await nextTurn()
  }
}

export async function finished(s: Streaming, signal: AbortSignal = new AbortController().signal): Promise<number | null> {
  const code = await s.exited
  await Promise.race([s.ended, s.proc.stdout ? quiet(s.proc.stdout as Socket, signal) : undefined])
  if (s.proc.stdout && !s.proc.stdout.readableEnded) s.proc.stdout.destroy()
  return code
}

export const lastLine = (text: string): string => text.trim().split(/\r?\n/).at(-1)?.trim() ?? ''
