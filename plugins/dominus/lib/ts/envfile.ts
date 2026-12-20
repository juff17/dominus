import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, resolve } from 'node:path'
import { type Env, joinPath } from './contract.ts'
import { errorMessage, logger } from './log.ts'
import { realpath } from './pypath.ts'

const LOG = logger('approval_guard')

function readLink(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch (e) {
    if (existsSync(file)) LOG.warn('worktree link unreadable', { path: file, err: errorMessage(e) })
    return ''
  }
}

function checkoutOf(root: string): string {
  const link = joinPath(root, '.git')
  if (!statSync(link, { throwIfNoEntry: false })?.isFile()) return root
  const gitdir = /^gitdir: (.+)$/m.exec(readLink(link))?.[1]?.trim()
  if (!gitdir) return root
  const linked = resolve(root, gitdir)
  const common = readLink(joinPath(linked, 'commondir')).trim()
  if (!common) return root
  const shared = resolve(linked, common)
  return basename(shared) === '.git' ? dirname(shared) : root
}

export function envFile(env: Env = process.env): string {
  if (env.DOMINUS_ENV_FILE) return env.DOMINUS_ENV_FILE
  const home = env.HOME || homedir()
  const installed = joinPath(home, '.local/share/dominus')
  const current = joinPath(installed, 'current')
  const root = realpath(existsSync(current) ? current : installed)
  if (existsSync(joinPath(root, '.git')) || !existsSync(current)) return joinPath(checkoutOf(root), '.env')
  return joinPath(env.XDG_CONFIG_HOME || joinPath(home, '.config'), 'dominus/.env')
}
