import { type ChildProcess, fork } from 'node:child_process'
import { join } from 'node:path'
import type { Logger } from '../../../core/log.ts'
import type { FromEngine, ToEngine } from './engine.ts'
import type { Word } from './timed.ts'

export type Engine = { warm: () => void; hear: (pcm: Uint8Array) => Promise<Word[]>; stop: (reason: string) => void; isUp: () => boolean; lastUsed: () => number }
type Waiting = { resolve: (words: Word[]) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }

const PASSED = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'ELECTRON_RUN_AS_NODE']
const LIMIT_MS = 60_000

const enginePath = (): string => process.env.DOMINUS_SPEECH_ENGINE || join(import.meta.dirname, 'engine.ts')

type Options = { modelDir: () => string; log: Logger; path?: () => string; limitMs?: number }

export function engineProcess({ modelDir, log, path = enginePath, limitMs = LIMIT_MS }: Options): Engine {
  let child: ChildProcess | null = null
  let nextId = 0
  let usedAt = 0
  const waiting = new Map<number, Waiting>()
  const stopped = new WeakSet<ChildProcess>()

  const settle = (id: number): Waiting | undefined => {
    const w = waiting.get(id)
    if (w) clearTimeout(w.timer)
    waiting.delete(id)
    return w
  }
  const failAll = (why: string) => {
    for (const id of waiting.keys()) settle(id)?.reject(new Error(why))
  }

  const gone = (c: ChildProcess, why: string) => {
    if (child !== c) return
    child = null
    failAll(why)
    c.kill('SIGKILL')
  }

  const start = (): ChildProcess => {
    const env = Object.fromEntries(PASSED.flatMap(k => (process.env[k] === undefined ? [] : [[k, process.env[k]]])))
    const c = fork(path(), [modelDir()], { env, execArgv: [], serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    child = c
    log.debug('speech engine starting', { pid: c.pid })
    c.on('message', (m: FromEngine) => {
      if (child !== c) return
      if ('isReady' in m) return log.info('speech engine started', { pid: c.pid, ms: m.ms })
      if (m.id === null) return log.error('speech engine not loaded', { pid: c.pid, err: 'err' in m ? m.err : '' })
      const w = settle(m.id)
      if ('err' in m) w?.reject(new Error(m.err))
      else w?.resolve(m.words)
    })
    c.on('error', err => {
      log.error('speech engine failed', { pid: c.pid, err })
      gone(c, err.message)
    })
    c.on('disconnect', () => gone(c, 'the speech engine stopped'))
    c.on('exit', (code, signal) => {
      if (!stopped.has(c)) log.error('speech engine exited', { pid: c.pid, exit: code, signal })
      gone(c, 'the speech engine stopped')
    })
    return c
  }

  const stop = (reason: string) => {
    const c = child
    if (!c) return
    child = null
    stopped.add(c)
    failAll(`the speech engine was stopped: ${reason}`)
    c.kill('SIGKILL')
    log.info('speech engine stopped', { pid: c.pid, reason })
  }

  const warm = () => {
    usedAt = Date.now()
    child ?? start()
  }

  return {
    warm,
    stop,
    isUp: () => child !== null,
    lastUsed: () => usedAt,
    hear: pcm =>
      new Promise((resolve, reject) => {
        warm()
        const id = ++nextId
        const timer = setTimeout(() => {
          log.error('speech engine hung', { pid: child?.pid, ms: limitMs })
          stop('hung')
        }, limitMs)
        waiting.set(id, { resolve, reject, timer })
        const c = child
        c?.send({ id, pcm } satisfies ToEngine, err => {
          if (err) gone(c, `the speech engine stopped: ${err.message}`)
        })
      }),
  }
}
