import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { constants } from 'node:os'

import { onPath } from '../../../core/forge.ts'
import { run as runProgram } from '../../../core/proc.ts'
import { Breaks, Lines } from '../../../agents/watching/lines.ts'
import { type Filter, LOG, TIMING } from './logs-filter.ts'
import { onExit } from '../../../agents/watching/shared.ts'

class NotInstalled extends Error {
  readonly code = 'ENOENT'
  constructor(prog: string) {
    super(`${prog} is not installed`)
    this.name = 'NotInstalled'
  }
}

const children = new Set<ChildProcess>()
let stopsChildren = false

export type Streaming = { proc: ChildProcess; exited: Promise<number | null>; ended: Promise<void>; code: () => number | null; done: () => boolean }

export function startStream(cmd: readonly string[], onLine: (line: string) => void, breaks: 'any' | 'newline' = Breaks.Any): Streaming {
  const prog = cmd[0] ?? ''
  if (prog.includes('/') ? !existsSync(prog) : !onPath(prog)) throw new NotInstalled(prog)
  if (!stopsChildren) {
    stopsChildren = true
    onExit(() => {
      for (const c of children) c.kill('SIGTERM')
    })
  }
  const proc = spawn('sh', ['-c', 'exec "$@" 2>&1', 'sh', ...cmd], { stdio: ['ignore', 'pipe', 'ignore'] })
  children.add(proc)
  const lines = new Lines(onLine, breaks)
  let code: number | null = null
  let done = false
  const exited = new Promise<number | null>(resolve => {
    proc.on('exit', (c, signal) => {
      done = true
      code = c ?? (signal ? -(constants.signals[signal] ?? 0) : null)
      children.delete(proc)
      resolve(code)
    })
    proc.on('error', () => {
      done = true
      children.delete(proc)
      resolve(null)
    })
  })
  const ended = new Promise<void>(resolve => {
    proc.stdout?.on('data', (d: Buffer) => lines.push(d))
    proc.stdout?.on('close', () => {
      lines.end()
      resolve()
    })
  })
  return { proc, exited, ended, code: () => code, done: () => done }
}

export async function stream(cmd: readonly string[], source: string, filt: Pick<Filter, 'feed'>): Promise<number | null> {
  const s = startStream(cmd, line => filt.feed(source, line))
  const code = await s.exited
  await s.ended
  return code
}

export type RunOut = [number, string, string]

const lastFailure = new Map<string, string>()

export async function run(cmd: readonly string[]): Promise<RunOut> {
  const got = await runProgram([...cmd], { timeout: TIMING.runTimeout * 1000, maxBuffer: 64 * 1024 * 1024 })
  const r: RunOut =
    got.code === 'ETIMEDOUT'
      ? [124, '', `timed out after ${TIMING.runTimeout}s`]
      : got.exit === null && /\bENOENT\b/.test(got.err)
        ? [127, '', `${cmd[0]} is not installed`]
        : got.exit === null && /\bEACCES\b/.test(got.err)
          ? [127, '', `${cmd[0]} can't be run (permission denied)`]
          : [got.exit ?? -9, got.out.trim(), got.err.startsWith('Command failed: ') ? '' : got.err.trim()]
  const [code, , err] = r
  if (code) {
    const what = cmd.slice(0, 3).join(' ')
    const level = lastFailure.get(what) === err ? 'debug' : 'warn'
    lastFailure.set(what, err)
    LOG[level]('command failed', { cmd, exit: code, err: err.slice(-4000) })
  }
  return r
}

export type Run = (cmd: readonly string[]) => Promise<RunOut>
