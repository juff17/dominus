import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const STUBS = ['ssh', 'curl', 'wget', 'secret-tool', 'xdg-open', 'xdg-mime', 'notify-send', 'gdbus', 'hyprctl', 'swaymsg', 'wmctrl', 'konsole', 'systemctl', 'journalctl', 'code']
const NEVER = [...STUBS, 'claude', 'agy', 'tmux', 'gh', 'glab', 'docker', 'kubectl', 'npm', 'sudo', 'apt-get', 'electron', 'dominus']

export const offlineEnv = (root, port) => ({
  NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, 'offline.mjs')).href}`,
  FUZZ_ONLY_PORT: String(port),
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CEILING_DIRECTORIES: root,
})

const open = new Set()
const dropAll = () => {
  for (const root of open) rmSync(root, { recursive: true, force: true })
}
process.once('exit', dropAll)

export function box() {
  const root = mkdtempSync(join(tmpdir(), 'dominus-fuzz-'))
  open.add(root)
  const dir = name => {
    const path = join(root, name)
    mkdirSync(path, { recursive: true })
    return path
  }
  const bin = dir('bin')
  for (const name of NEVER) writeFileSync(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const state = dir('state')
  const env = {
    HOME: dir('home'),
    XDG_RUNTIME_DIR: dir('run'),
    XDG_STATE_HOME: state,
    XDG_CONFIG_HOME: dir('config'),
    XDG_CACHE_HOME: dir('cache'),
    CLAUDE_CONFIG_DIR: dir('claude'),
    TMPDIR: dir('tmp'),
    TMUX_TMPDIR: dir('tmux'),
    DOMINUS_HOME: dir('install'),
    AGENT_HUB_LOG_DIR: dir('logs'),
    AGENT_HUB_LOG_LEVEL: 'warn',
    AGENT_HUB_SETTINGS: join(state, 'agent-hub', 'settings.json'),
    TODO_FILE: join(state, 'agent-hub', 'todos.json'),
    DOMINUS_ENV_FILE: join(root, '.env'),
    DOMINUS_KEYRING: 'off',
    DOMINUS_MCP_PORT: '0',
    PATH: `${bin}:/usr/bin:/bin`,
    LANG: 'C.UTF-8',
    TZ: 'UTC',
    ...offlineEnv(root, 0),
  }
  dir('state/agent-hub')
  dir('run/agent-hub')
  dir('work')
  return {
    root,
    env,
    cleanup: () => {
      rmSync(root, { recursive: true, force: true, maxRetries: 3 })
      open.delete(root)
    },
  }
}
