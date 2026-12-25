import { type Dirent, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { file as contractFile } from '../core/contract.ts'
import { errorMessage, logger, warnOnce } from '../core/log.ts'
import { CONF } from '../core/paths.ts'
import { isDir } from '../core/repos.ts'
import { t } from '../core/text.ts'
import { envFile } from '../settings/env.ts'
import sandboxFile from './sandbox.json' with { type: 'json' }

const log = logger('sandbox')

export const SANDBOX_FILE = fileURLToPath(new URL('./sandbox.json', import.meta.url))

const LIVE = ['backend', 'ghostty', 'theme', 'plugins', 'install', 'install.sh', 'desktop', 'package.json', 'node_modules', '.pre-commit-config.yaml', 'test.sh', 'tests']
const OPEN = ['.claude', '.git']
const CLOSED_INSIDE = ['.git/hooks', '.git/config', '.claude/settings.json', '.claude/settings.local.json']
const real = (p: string): string => (existsSync(p) ? realpathSync(p) : p)
export function checkoutDenies(checkout: string): string[] {
  let names: string[] = []
  try {
    names = readdirSync(checkout).filter(n => !OPEN.includes(n))
  } catch (err) {
    log.error('checkout unreadable, so only its known folders are closed', { path: checkout, err })
  }
  return [...new Set([...LIVE, ...names]), ...CLOSED_INSIDE].map(n => join(checkout, n)).filter(p => existsSync(p))
}

export function sandboxRefusal(cwd: string, home = homedir(), checkout = real(dirname(CONF))): string | null {
  const at = real(resolve(cwd))
  const holds = (p: string) => at === p || p.startsWith(at.endsWith(sep) ? at : at + sep)
  if (holds(real(home))) return t('agents.sandbox.holdsHome', { path: at })
  if (holds(checkout)) return t('agents.sandbox.holdsCheckout', { path: at })
  return null
}

export const isCheckout = (cwd: string, checkout = real(dirname(CONF))): boolean => real(resolve(cwd)) === checkout

const MADE: Record<string, string | null> = {
  '~/.local/state/agent-hub/settings.json': '{}\n',
  '~/.local/state/agent-hub/api-tokens.json': '{ "tokens": [] }\n',
  '~/.local/state/agent-hub/monitors': null,
  '~/.local/state/agent-hub/jobs': null,
  '~/.local/state/agent-hub/log-center': null,
  '~/.local/state/agent-hub/tickets': null,
  '~/.local/state/agent-hub/reviewed': null,
  '~/.local/state/agent-hub/viewed': null,
  '~/.local/state/agent-hub/logs': null,
  '~/.local/state/agent-hub/images': null,
  '~/.local/state/agent-hub/test-env-secrets': null,
  '~/.cache/pr-babysit': null,
  '~/.cache/ghostty-layout': null,
}
const inHome = (p: string, home = homedir()): string => (p.startsWith('~/') ? join(home, p.slice(2)) : p)

export function prepareSandbox(warn: (path: string, err: unknown) => void = () => {}, home = homedir()): void {
  for (const [p, body] of Object.entries(MADE)) {
    const path = inHome(p, home)
    if (existsSync(path)) continue
    try {
      if (body === null) mkdirSync(path, { recursive: true, mode: 0o700 })
      else {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        writeFileSync(path, body, { flag: 'wx', mode: 0o600 })
      }
    } catch (err) {
      warn(path, err)
    }
  }
}

const HERE = '**/'
const globName = (glob: string): RegExp => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`)
const SECRET_NAMES = sandboxFile.sandbox.filesystem.denyRead.filter(p => p.startsWith(HERE)).map(p => globName(p.slice(HERE.length)))
export const isSecretName = (name: string): boolean => SECRET_NAMES.some(r => r.test(name))
const WALK_SKIP = new Set(['node_modules', '.git'])

function secretFilesUnder(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      log.debug('secret scan skipped a folder', { path: dir, err: errorMessage(err) })
      return
    }
    for (const e of entries) {
      const path = join(dir, e.name)
      if (e.isDirectory()) {
        if (!WALK_SKIP.has(e.name)) walk(path)
      } else if (isSecretName(e.name)) out.push(path)
    }
  }
  walk(root)
  return out
}

const gitPointer = (dotGit: string): string | undefined => {
  try {
    return /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1]?.trim()
  } catch (err) {
    warnOnce(log, 'git pointer unreadable', err, { path: dotGit })
    return undefined
  }
}

const commonDirOf = (gitDir: string): string => {
  try {
    return resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())
  } catch (err) {
    warnOnce(log, 'git common folder unreadable', err, { path: gitDir })
    return gitDir
  }
}

export function mainCheckoutOf(cwd: string): string | null {
  for (let d = resolve(cwd); d !== dirname(d); d = dirname(d)) {
    const dotGit = join(d, '.git')
    if (isDir(dotGit)) return d
    const pointer = gitPointer(dotGit)
    if (!pointer) continue
    const common = commonDirOf(resolve(d, pointer))
    return basename(common) === '.git' ? dirname(common) : null
  }
  return null
}

export function secretReadDenies(cwd: string, home = homedir()): string[] {
  const at = real(resolve(cwd))
  const main = mainCheckoutOf(at)
  const outside = main && real(main) !== at && real(main) !== real(home) ? secretFilesUnder(main) : []
  return [...sandboxFile.sandbox.filesystem.denyRead.filter(p => p.startsWith(HERE)).map(p => join(at, p)), ...outside]
}

export type SandboxSettings = typeof sandboxFile & { env: Record<string, string> }
export function sandboxSettings(localSockets: boolean, cwd?: string, checkout?: string): string {
  return JSON.stringify(sandboxRules(localSockets, cwd, checkout))
}
export function sandboxRules(localSockets: boolean, cwd?: string, checkout = real(dirname(CONF))): SandboxSettings {
  const s: SandboxSettings = structuredClone(sandboxFile)
  if (localSockets) s.sandbox.network = { ...s.sandbox.network, allowAllUnixSockets: true }
  const denyRead = s.sandbox.filesystem.denyRead
  const local = cwd ? [...denyRead.filter(p => !p.startsWith(HERE)), ...secretReadDenies(cwd)] : denyRead
  s.sandbox.filesystem.denyRead = [...new Set([...local, ...[envFile(), real(join(checkout, '.env'))].filter(p => existsSync(p))])]
  s.sandbox.filesystem.denyWrite = [...s.sandbox.filesystem.denyWrite, ...checkoutDenies(checkout)]
  s.env = { ...s.env, AGENT_HUB_SANDBOX_LOG_DIR: join(dirname(contractFile('logs', { ...process.env, AGENT_HUB_LOG_DIR: '' })), 'sandbox-logs') }
  return s
}
export const SANDBOX_SETTINGS = sandboxSettings(false)
