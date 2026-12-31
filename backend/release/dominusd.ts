import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { readProposals } from '../agents/proposals.ts'
import { call } from '../core/api.ts'
import { file } from '../core/contract.ts'
import { rec, str } from '../core/json.ts'
import { errCode, logger } from '../core/log.ts'
import { RUN, bin } from '../core/paths.ts'
import { alivePid, readCmdline } from '../core/procfs.ts'
import { StartedBy, ensureApi, startAfresh } from '../core/start.ts'
import { readVersion } from './layout.ts'

const log = logger('dominus')
type Say = (line: string) => void

const STOP_MS = 5000
const ASK_MS = 3000
const START_MS = 10_000
const START_TRIES = 3
export const SEND_MS = 190_000

export function pidIn(path: string): number {
  try {
    return Number(readFileSync(path, 'utf8').trim()) || 0
  } catch (err) {
    if (errCode(err) === 'ENOENT') return 0
    throw err
  }
}

export const StopResult = { None: 'none', Stopped: 'stopped', Killed: 'killed' } as const
export type StopResult = (typeof StopResult)[keyof typeof StopResult]
function signaled(pid: number, signal: 'SIGTERM' | 'SIGKILL'): boolean {
  try {
    process.kill(pid, signal)
    return true
  } catch (err) {
    if (errCode(err) !== 'ESRCH') throw err
    log.debug('process already gone', { pid })
    return false
  }
}

type Busy = { ask?: (pid: number) => Promise<boolean>; is: (pid: number) => boolean; waitMs: number; say: () => void }
export async function stopFrom(pidFile: string, isIt: (cmdline: string) => boolean, name: string, waitMs = STOP_MS, busy?: Busy): Promise<StopResult> {
  const pid = pidIn(pidFile)
  if (!pid || !alivePid(pid)) return 'none'
  let cmdline = ''
  try {
    cmdline = readCmdline(pid)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return 'none'
    throw err
  }
  if (!isIt(cmdline)) {
    log.warn('pid file names another process', { id: name, pid, cmd: cmdline.slice(0, 200) })
    return 'none'
  }
  const isAsked = (await busy?.ask?.(pid)) ?? false
  if (!isAsked && !signaled(pid, 'SIGTERM')) return 'stopped'
  const started = Date.now()
  let limit = waitMs
  while (alivePid(pid)) {
    if (Date.now() - started >= limit) {
      if (!busy || limit >= busy.waitMs || !(isAsked || busy.is(pid))) {
        if (!signaled(pid, 'SIGKILL')) break
        log.warn('process killed', { id: name, pid, ms: limit })
        return 'killed'
      }
      limit = busy.waitMs
      log.info('process still busy', { id: name, pid, ms: limit })
      busy.say()
    }
    // ast-grep-ignore: await-in-loop
    await sleep(100)
  }
  log.info('process stopped', { id: name, pid, isAsked, ms: Date.now() - started })
  return 'stopped'
}

const isDominusd = (cmdline: string): boolean => cmdline.includes('daemon/dominusd.ts')

const isSending = (pid: number): boolean => pidIn(file('dominusdPid')) !== pid || pidIn(join(RUN, 'dominusd.sending')) === pid || readProposals().some(p => 'running' in p && rec(p.running).pid === pid)

const statusOf = (method: string, path: string, body?: unknown): Promise<{ status: number; said: Record<string, unknown> }> =>
  call(method, path, body, file('api'), { timeoutMs: ASK_MS }).then(
    r => ({ status: r.status, said: rec(r.body) }),
    (err: unknown) => {
      log.info('dominusd not answering', { cmd: [method, path], err })
      return { status: 0, said: {} }
    },
  )

async function askToFinish(pid: number, by: StartedBy): Promise<boolean> {
  const { status, said } = await statusOf('POST', '/v1/stop', { by })
  if (status === 202 && said.pid === pid) return true
  log.info('dominusd can’t be asked to finish', { pid, status })
  return false
}

export const stopDominusd = (say: Say, by: StartedBy = StartedBy.Command): Promise<StopResult> =>
  stopFrom(file('dominusdPid'), isDominusd, 'dominusd', STOP_MS, {
    ask: pid => askToFinish(pid, by),
    is: isSending,
    waitMs: SEND_MS,
    say: () => say('  dominusd is still finishing something, such as a push you approved. Waiting for it, up to 3 minutes.'),
  })

export async function startDaemon(inUse: () => string | null, say: Say, by: StartedBy = StartedBy.Command): Promise<boolean> {
  let refused = ''
  for (let i = 1; i <= START_TRIES; i++) {
    const dir = inUse()
    const want = dir ? readVersion(dir) : ''
    const dominusd = dir ? join(dir, 'backend', 'bin', 'dominusd') : bin('dominusd')
    if (!existsSync(dominusd)) {
      log.error('dominusd missing', { path: dominusd })
      say(`  dominusd: not started (${dominusd} is missing)`)
      return false
    }
    startAfresh()
    // ast-grep-ignore: await-in-loop
    if (!(await ensureApi(by, { waitMs: START_MS, dominusd }))) break
    // ast-grep-ignore: await-in-loop
    const { said } = await statusOf('GET', '/v1/health')
    const runs = str(said.build)
    refused = str(said.refused)
    if ((!want || runs === want) && !refused) {
      say('  dominusd: started')
      return true
    }
    log.warn('not the dominusd that was wanted', { id: runs, want, refused, n: i })
    // ast-grep-ignore: await-in-loop
    if (i < START_TRIES) await stopDominusd(say, by)
  }
  if (refused) say(`  dominusd: it runs, but can’t open your data yet: ${refused}`)
  else say(`  dominusd: it didn’t start. Look in ${file('logs')} to see why, then run dominus restart.`)
  return false
}
