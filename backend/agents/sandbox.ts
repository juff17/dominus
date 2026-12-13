import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { file as contractFile } from '../core/contract.ts'
import { CONF } from '../core/paths.ts'
import { SOCKETS } from '../browser/paths.ts'
import { t } from '../core/text.ts'
import sandboxFile from './sandbox.json' with { type: 'json' }

export const SANDBOX_FILE = fileURLToPath(new URL('./sandbox.json', import.meta.url))

const LIVE = ['backend', 'ghostty', 'theme', 'plugins', 'install', 'install.sh', 'desktop', 'package.json', 'node_modules', '.pre-commit-config.yaml', 'test.sh', 'tests']
const OPEN = ['.claude', '.git']
const CLOSED_INSIDE = ['.git/hooks', '.git/config', '.claude/settings.json', '.claude/settings.local.json']
const real = (p: string): string => (existsSync(p) ? realpathSync(p) : p)
export function checkoutDenies(checkout: string): string[] {
  let names: string[] = []
  try {
    names = readdirSync(checkout).filter(n => !OPEN.includes(n))
  } catch {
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
  '~/.local/state/agent-hub/tickets': null,
  '~/.local/state/agent-hub/reviewed': null,
  '~/.local/state/agent-hub/viewed': null,
  '~/.local/state/agent-hub/logs': null,
  '~/.local/state/agent-hub/images': null,
  '~/.local/state/agent-hub/browsers': null,
  '~/.cache/pr-babysit': null,
  '~/.cache/ghostty-layout': null,
  '~/.cache/ms-playwright': null,
}
const inHome = (p: string, home = homedir()): string => (p.startsWith('~/') ? join(home, p.slice(2)) : p)

export function prepareSandbox(warn: (path: string, err: unknown) => void = () => {}, home = homedir(), sockets = SOCKETS()): void {
  try {
    mkdirSync(sockets, { recursive: true, mode: 0o700 })
  } catch (err) {
    warn(sockets, err)
  }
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

export type SandboxSettings = typeof sandboxFile & { env: Record<string, string> }
export function sandboxSettings(localSockets: boolean): string {
  return JSON.stringify(sandboxRules(localSockets))
}
export function sandboxRules(localSockets: boolean): SandboxSettings {
  const s: SandboxSettings = structuredClone(sandboxFile)
  if (localSockets) s.sandbox.network = { ...s.sandbox.network, allowAllUnixSockets: true }
  const checkout = real(dirname(CONF))
  s.sandbox.filesystem.denyWrite = [...s.sandbox.filesystem.denyWrite, ...checkoutDenies(checkout)]
  s.env = { ...s.env, AGENT_HUB_SANDBOX_LOG_DIR: join(dirname(contractFile('logs', { ...process.env, AGENT_HUB_LOG_DIR: '' })), 'sandbox-logs') }
  return s
}
export const SANDBOX_SETTINGS = sandboxSettings(false)
