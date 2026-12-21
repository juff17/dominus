import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, realpathSync, renameSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import { readPlain, readTextFile, writeAtomic } from '../core/json.ts'
import { errorMessage, logger } from '../core/log.ts'
import { currentLink, installRoot } from '../core/paths.ts'
import { JIRA_KEYS, TOKEN_STORE, homeEnvFile, parseEnv, setEnvLines } from './env.ts'

const log = logger('settings')

const LOGIN: readonly string[] = [...JIRA_KEYS, TOKEN_STORE]
const LOGIN_SET: readonly string[] = LOGIN.filter(k => k !== 'JIRA_TOKEN_KIND')

export const EnvMove = { Moved: 'moved', Kept: 'kept', Failed: 'failed', None: 'none' } as const
export type EnvMove = (typeof EnvMove)[keyof typeof EnvMove]

function checkoutOf(root: string): string {
  const link = join(root, '.git')
  if (!statSync(link, { throwIfNoEntry: false })?.isFile()) return root
  const gitdir = /^gitdir: (.+)$/m.exec(readTextFile(link, log, 'worktree link unreadable') ?? '')?.[1]?.trim()
  if (!gitdir) return root
  const linked = resolve(root, gitdir)
  const common = readTextFile(join(linked, 'commondir'), log, 'worktree link unreadable')?.trim()
  if (!common) return root
  const shared = resolve(linked, common)
  return basename(shared) === '.git' ? dirname(shared) : root
}

function installedCheckout(env: NodeJS.ProcessEnv): string | null {
  const current = currentLink(installRoot(env))
  if (!existsSync(join(current, '.git'))) return null
  return checkoutOf(realpathSync(current))
}

function merged(ours: string, theirs: string): { text: string; clashes: string[] } {
  const have = parseEnv(ours)
  const hasLogin = LOGIN_SET.some(k => have[k])
  const wanted = Object.entries(parseEnv(theirs)).filter(([k, v]) => v && have[k] !== v)
  const clashes = wanted.filter(([k]) => (LOGIN.includes(k) ? hasLogin : have[k])).map(([k]) => k)
  return { text: setEnvLines(ours, Object.fromEntries(wanted)), clashes }
}

function linkOver(old: string, to: string): void {
  const tmp = `${old}.${randomBytes(8).toString('hex')}.tmp`
  symlinkSync(to, tmp)
  try {
    renameSync(tmp, old)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}

export function moveCheckoutEnv(root: string, env: NodeJS.ProcessEnv = process.env): EnvMove {
  const to = homeEnvFile(env)
  let old = ''
  try {
    if (!existsSync(join(root, '.git'))) return EnvMove.None
    const checkout = checkoutOf(realpathSync(root))
    old = join(checkout, '.env')
    const isElsewhere = !!env.DOMINUS_ENV_FILE && env.DOMINUS_ENV_FILE !== old
    if (isElsewhere || installedCheckout(env) !== checkout) return EnvMove.None
    if (!lstatSync(old, { throwIfNoEntry: false })?.isFile()) return EnvMove.None
    const theirs = readPlain(old)
    const { text, clashes } = existsSync(to) ? merged(readPlain(to), theirs) : { text: theirs, clashes: [] }
    if (clashes.length) {
      log.warn('checkout env kept', { path: old, to, keys: clashes })
      return EnvMove.Kept
    }
    writeAtomic(to, text, 0o600)
    linkOver(old, to)
    log.info('checkout env moved', { path: old, to })
    return EnvMove.Moved
  } catch (err) {
    log.warn('checkout env not moved', { path: old, to, err: errorMessage(err) })
    return EnvMove.Failed
  }
}
