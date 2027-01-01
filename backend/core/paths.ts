import { accessSync, constants, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dir, file, socket } from './contract.ts'
import { errCode, errorMessage, logger, warnOnce } from './log.ts'

const env = process.env
const log = logger('paths')

export const RUN = dir('run')
export const STATE = dir('state')
export const REVIEWED = join(STATE, 'reviewed')
export const VIEWED = join(STATE, 'viewed')
export const FLAGS = join(STATE, 'flags')
export const STOPPED = join(RUN, 'stopped')
export const BROWSER_SOCKET = join(RUN, 'browser.sock')
export const BROWSER_PROFILES = join(STATE, 'browser')
export const CLAUDE_DIR = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
export const CLAUDE_FILE = file('claude')
export const ANTIGRAVITY_DIR = env.DOMINUS_ANTIGRAVITY_DIR || join(homedir(), '.gemini', 'antigravity-cli')
export const SESSIONS = file('sessions')
export const JOBS_DIR = file('jobs')
export const withdrawalsDir = (): string => join(dir('closedState'), 'withdrawals')
export const installRoot = (e: NodeJS.ProcessEnv = env): string => e.DOMINUS_HOME || join(e.HOME || homedir(), '.local', 'share', 'dominus')
export const currentLink = (root: string): string => join(root, 'current')
type ClaudeBinOptions = { env?: NodeJS.ProcessEnv; read?: (path: string) => string; runnable?: (path: string) => boolean }

export const realOf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch (err) {
    warnOnce(log, 'path not resolved', err, { path })
    return resolve(path)
  }
}

export const isRunnable = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK)
    return true
  } catch (err) {
    log.debug('path not runnable', { path, err })
    return false
  }
}

export const inPath = (cmd: string, path = env.PATH): string[] =>
  (path ?? '')
    .split(delimiter)
    .filter(Boolean)
    .map(dir => join(dir, cmd))

function savedClaude(read: (path: string) => string): string {
  try {
    return read(CLAUDE_FILE).trim()
  } catch (err) {
    if (errCode(err) === 'ENOENT') log.debug('no saved claude path', { path: CLAUDE_FILE })
    else log.warn('saved claude path unreadable', { path: CLAUDE_FILE, err: errorMessage(err) })
    return ''
  }
}

export function claudeBin({ env: e = env, read = p => readFileSync(p, 'utf8'), runnable = isRunnable }: ClaudeBinOptions = {}): string {
  if (e.AGENT_HUB_CLAUDE) return e.AGENT_HUB_CLAUDE
  const home = e.HOME || homedir()
  const places = [...inPath('claude', e.PATH), savedClaude(read), join(home, '.local/bin/claude'), join(home, '.claude/local/claude'), '/usr/local/bin/claude']
  return places.find(p => p && runnable(p)) ?? 'claude'
}

export const hasClaude = (): boolean => isRunnable(claudeBin())

export function agyBin({ env: e = env, runnable = isRunnable }: Pick<ClaudeBinOptions, 'env' | 'runnable'> = {}): string {
  if (e.DOMINUS_AGY) return e.DOMINUS_AGY
  const home = e.HOME || homedir()
  const places = [...inPath('agy', e.PATH), join(home, '.local/bin/agy'), '/usr/local/bin/agy']
  return places.find(p => p && runnable(p)) ?? 'agy'
}

export const TABS_SOCKET = socket('tabs')
export const JOBS_SOCKET = socket('jobs')

export const CONF = resolve(dirname(fileURLToPath(import.meta.url)), '..')

export const bin = (name: string): string => join(CONF, 'bin', name)

export const stable = (program: string, root = installRoot()): string => {
  const link = join(currentLink(root), 'backend', 'bin', basename(program))
  return isRunnable(link) ? link : program
}

export const expandHome = (p: string): string => (p === '~' ? homedir() : p.startsWith('~/') ? homedir() + p.slice(1) : p)
export const tilde = (p: string): string => {
  const home = homedir()
  return p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p
}

if (import.meta.main && process.argv[2] === 'claude') process.stdout.write(`${claudeBin()}\n`)
