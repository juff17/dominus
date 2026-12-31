import { spawn } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { call, cantConnect, forgetHeard, heardLately } from './api.ts'
import { file } from './contract.ts'
import { writeAtomic } from './json.ts'
import { errCode, logger } from './log.ts'
import { CONF, bin, installRoot, realOf, stable } from './paths.ts'

const log = logger('client')

export const StartedBy = { App: 'app', Agent: 'agent', Hook: 'hook', Command: 'command', Itself: 'dominusd' } as const
export type StartedBy = (typeof StartedBy)[keyof typeof StartedBy]

const START_WAIT_MS = 5000
const HEALTH_MS = 5000
const ASK_EVERY_MS = 100
const RETRY_START_MS = 10_000
const MAX_RETRY_MS = 60_000
type Failed = { n: number; at: number }
export const failedFile = (socketPath: string): string => `${socketPath}.failed`
export const retryAfter = (n: number): number => Math.min(RETRY_START_MS * 2 ** Math.max(0, n - 1), MAX_RETRY_MS)

function lastFailed(socketPath: string): Failed | null {
  try {
    const v: unknown = JSON.parse(readFileSync(failedFile(socketPath), 'utf8'))
    if (typeof v === 'object' && v && 'n' in v && 'at' in v && typeof v.n === 'number' && typeof v.at === 'number') return { n: v.n, at: v.at }
    log.warn('start record unreadable', { path: failedFile(socketPath), err: 'not a record' })
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('start record unreadable', { path: failedFile(socketPath), err })
  }
  return null
}

function noteFailed(socketPath: string, since: number): void {
  const was = lastFailed(socketPath)
  if (was && was.at >= since && was.at <= Date.now()) return
  const n = (was?.n ?? 0) + 1
  try {
    writeAtomic(failedFile(socketPath), JSON.stringify({ n, at: Date.now() }))
  } catch (err) {
    log.warn('start record not written', { path: failedFile(socketPath), err })
  }
}

function forgetFailed(socketPath: string): void {
  try {
    unlinkSync(failedFile(socketPath))
    log.info('failed starts forgotten', { path: socketPath })
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('start record not removed', { path: failedFile(socketPath), err })
  }
}

export function startAfresh(socketPath = file('api')): void {
  forgetHeard(socketPath)
  forgetFailed(socketPath)
}

const tooSoon = (socketPath: string): boolean => {
  const f = lastFailed(socketPath)
  const now = Date.now()
  return !!f && f.at <= now && now - f.at < retryAfter(f.n)
}

async function answers(socketPath: string): Promise<boolean> {
  const status = await call('GET', '/v1/health', undefined, socketPath, { timeoutMs: HEALTH_MS }).then(
    r => r.status,
    (err: unknown) => {
      if (!cantConnect(err)) log.debug('health check failed', { path: socketPath, err })
      return 0
    },
  )
  if (status !== 200) return false
  if (existsSync(failedFile(socketPath))) forgetFailed(socketPath)
  return true
}

const programOf = (dir: string): string => dirname(dirname(dir))

export function dominusdInUse(root = installRoot()): string | null {
  const own = bin('dominusd')
  const program = stable(own, root)
  return program === own || realOf(programOf(program)) === realOf(CONF) ? null : program
}

export function startDominusd(path: string, by: StartedBy): () => boolean {
  log.info('dominusd starting', { path, by })
  const child = spawn(path, [], { detached: true, stdio: 'ignore' })
  let isOver = false
  child.on('error', err => {
    isOver = true
    log.error('dominusd not started', { path, by, err })
  })
  child.on('exit', () => {
    isOver = true
  })
  child.unref()
  return () => !isOver
}

export type StartOptions = { socketPath?: string; waitMs?: number; slowestMs?: number; dominusd?: string }
const starting = new Map<string, Promise<boolean>>()

export function ensureApi(by: StartedBy, { socketPath = file('api'), waitMs = START_WAIT_MS, slowestMs = waitMs, dominusd = stable(bin('dominusd')) }: StartOptions = {}): Promise<boolean> {
  if (heardLately(socketPath)) return Promise.resolve(true)
  const under = starting.get(socketPath)
  if (under) return under
  const p = startApi(by, { socketPath, waitMs, slowestMs, dominusd }).finally(() => starting.delete(socketPath))
  starting.set(socketPath, p)
  return p
}

async function startApi(by: StartedBy, { socketPath, waitMs, slowestMs, dominusd }: Required<StartOptions>): Promise<boolean> {
  if (await answers(socketPath)) return true
  if (tooSoon(socketPath)) return false
  const since = Date.now()
  if (!existsSync(dominusd)) {
    noteFailed(socketPath, since)
    log.error('dominusd missing', { path: dominusd })
    return false
  }
  const isComing = startDominusd(dominusd, by)
  const took = (): number => Date.now() - since
  while (took() < waitMs || (isComing() && took() < slowestMs)) {
    // ast-grep-ignore: await-in-loop
    if (await answers(socketPath)) return true
    // ast-grep-ignore: await-in-loop
    await sleep(ASK_EVERY_MS)
  }
  noteFailed(socketPath, since)
  log.error('dominusd not answering', { path: socketPath, by, ms: took() })
  return false
}
