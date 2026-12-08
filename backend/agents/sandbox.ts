// Everything about running an agent in Claude Code's sandbox but whether it
// does (sandbox-policy.ts says that): the rules a fixed file can't hold, the
// starts it refuses, and what's made before one starts. sandbox.json holds
// the rest, as Claude Code's own settings; launch.ts passes both with
// --settings, and services/launch.ts calls prepareSandbox and keeps a
// refused start from running.

import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { file as contractFile } from '../core/contract.ts'
import { CONF } from '../core/paths.ts'
import { t } from '../core/text.ts'
import sandboxFile from './sandbox.json' with { type: 'json' }

// Claude Code's strict sandbox, for agents that write code unattended: writes
// stay in the folder they start in, and secrets stay unreadable. Monitors
// never get it: their scripts call gh, glab and docker, which need your login
// and can't work in the sandbox. Sessions you start yourself don't load it.
export const SANDBOX_FILE = fileURLToPath(new URL('./sandbox.json', import.meta.url))

// What sandbox.json, a fixed file, can't say: this checkout, whose code runs
// unsandboxed (dominusd, the tray, the approval scripts, the Plasma widget,
// the commit hooks, what install.sh and npm run), so an agent that rewrote
// it would run outside; and where a sandboxed agent's own scripts log, apart
// from the logs unsandboxed processes append to (one linked by an agent
// would carry its text into a file of yours). Every entry of the checkout is
// closed but .claude, where agents' worktrees are, and .git, which a commit
// in a worktree writes; of those, what runs or is read as settings is closed
// too. LIVE holds whether or not the folder can be read.
const LIVE = ['backend', 'ghostty', 'theme', 'plugins', 'plasmoid', 'install', 'install.sh', 'desktop', 'package.json', 'node_modules', '.pre-commit-config.yaml', 'test.sh', 'tests']
const OPEN = ['.claude', '.git']
const CLOSED_INSIDE = ['.git/hooks', '.git/config', '.claude/settings.json', '.claude/settings.local.json']
const real = (p: string): string => (existsSync(p) ? realpathSync(p) : p)
export function checkoutDenies(checkout: string): string[] {
  let names: string[] = []
  try {
    names = readdirSync(checkout).filter(n => !OPEN.includes(n))
  } catch {
    // An unreadable checkout: LIVE still holds.
  }
  // Only what's there: a deny on a path that isn't makes bubblewrap put an
  // empty file in its place while each command runs.
  return [...new Set([...LIVE, ...names]), ...CLOSED_INSIDE].map(n => join(checkout, n)).filter(p => existsSync(p))
}

// The sandbox lets an agent write the folder it starts in, and no list of
// what to keep closed in it holds for one that holds your home (home itself,
// the Default folder when none is set, or above it) or this checkout: links
// there lead into folders it may write, repos further down keep their hooks
// open, and git takes its config from wherever a .git it can rewrite says.
// Such an agent doesn't start: why, or null when it may.
export function sandboxRefusal(cwd: string, home = homedir(), checkout = real(dirname(CONF))): string | null {
  const at = real(resolve(cwd))
  const holds = (p: string) => at === p || p.startsWith(at.endsWith(sep) ? at : at + sep)
  if (holds(real(home))) return t('agents.sandbox.holdsHome', { path: at })
  if (holds(checkout)) return t('agents.sandbox.holdsCheckout', { path: at })
  return null
}

// Whether cwd is this checkout itself, whose refusal an agent asked to work
// in its own worktree gets past: services/agents.ts makes the worktree
// first and starts it there.
export const isCheckout = (cwd: string, checkout = real(dirname(CONF))): boolean => real(resolve(cwd)) === checkout

// A deny on a path that isn't there has bubblewrap put an empty file in its
// place while each sandboxed command runs: a writer then can't replace it
// (settings are saved by a rename), and a lock taker takes it for held. So
// what sandbox.json's denies name is made before a sandboxed agent starts,
// as what it is (prepareSandbox). The locks beside them aren't denied at
// all: one is there only while it's taken, so a deny would put that empty
// file back for an agent's whole life, and an agent that made one itself
// only holds settings changes off until it's stale.
const MADE: Record<string, string | null> = {
  '~/.local/state/agent-hub/settings.json': '{}\n',
  '~/.local/state/agent-hub/api-tokens.json': '{ "tokens": [] }\n',
  '~/.local/state/agent-hub/tray.json': '{}\n',
  '~/.local/state/agent-hub/monitors': null,
  '~/.local/state/agent-hub/tickets': null,
  '~/.local/state/agent-hub/reviewed': null,
  '~/.local/state/agent-hub/viewed': null,
  '~/.local/state/agent-hub/logs': null,
  '~/.local/state/agent-hub/images': null,
  '~/.cache/pr-babysit': null,
  '~/.cache/ghostty-layout': null,
}
const inHome = (p: string, home = homedir()): string => (p.startsWith('~/') ? join(home, p.slice(2)) : p)

// Makes what's missing of MADE, never over what's there (O_EXCL). Ones it
// can't make are left to the deny as before; the reason goes to `warn`.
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

// sandbox.json keeps Unix sockets closed: one open would reach the layout's
// tmux servers, and through them run anything outside the sandbox. The
// settings go as JSON on the command line rather than a file, so nothing a
// sandboxed agent can write is read by the next one's claude. A second
// --settings file wouldn't do: claude reads only one.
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
