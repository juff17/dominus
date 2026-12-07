// The sandbox the contract tests and some unit tests run in: a temp folder
// holding home, the XDG folders, settings and tmux socket names, never your own.
//
//   const box = sandbox('contract-py')   // box.env is the environment to run with
//   box.settings({ ... }); box.write('home/x.json', { ... })
//   box.cleanup()

import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO = join(HERE, '..')
// The backend, and the Ghostty workspace beside it.
export const CONF = join(REPO, 'backend')
export const BIN = join(CONF, 'bin')
export const GHOSTTY = join(REPO, 'ghostty')

let serial = 0

// `env` points $HOME, the XDG folders, settings, temp files and the tmux
// sockets into a temp folder.
export function sandbox(name = 'test') {
  const root = mkdtempSync(join(tmpdir(), `agent-hub-${name}-`))
  const dir = sub => {
    const p = join(root, sub)
    mkdirSync(p, { recursive: true })
    return p
  }
  const home = dir('home')
  const runtime = dir('runtime')
  const state = dir('state')
  const cache = dir('cache')
  const config = dir('config')
  const claude = dir('claude')
  // The pid alone can repeat: sandboxes each have a pid namespace of their own.
  const tag = `${process.pid}-${++serial}-${randomBytes(3).toString('hex')}`
  const env = {
    HOME: home,
    XDG_RUNTIME_DIR: runtime,
    XDG_STATE_HOME: state,
    XDG_CACHE_HOME: cache,
    XDG_CONFIG_HOME: config,
    CLAUDE_CONFIG_DIR: claude,
    AGENT_HUB_SETTINGS: join(state, 'agent-hub', 'settings.json'),
    AGENT_HUB_TABS_SOCKET: `test-tabs-${tag}`,
    GHOSTTY_TABS_SOCKET: `test-tabs-${tag}`,
    GHOSTTY_LAYOUT_SOCKET: `test-layout-${tag}`,
    GHOSTTY_LOG_DIR: join(state, 'ghostty-layout', 'logs'),
    TODO_FILE: join(state, 'agent-hub', 'todos.json'),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: 'C.UTF-8',
    PATH: process.env.PATH,
    TZ: 'UTC',
    // Temp files and tmux's sockets too, so a test needs no /tmp of its own.
    TMPDIR: dir('tmp'),
    TMUX_TMPDIR: dir('tmux'),
    // Install's copy of .env.example, never the repo's own .env.
    DOMINUS_ENV_FILE: join(root, '.env'),
  }
  mkdirSync(dirname(env.AGENT_HUB_SETTINGS), { recursive: true })
  mkdirSync(dirname(env.TODO_FILE), { recursive: true })
  return {
    root,
    home,
    runtime,
    state,
    cache,
    config,
    claude,
    env,
    write(path, content) {
      const p = path.startsWith('/') ? path : join(root, path)
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`)
      return p
    },
    settings(values) {
      writeFileSync(env.AGENT_HUB_SETTINGS, `${JSON.stringify(values, null, 2)}\n`)
    },
    cleanup() {
      // With the box's env: its TMUX_TMPDIR is where its sockets are, and
      // without it the servers a test started would outlive it.
      for (const socket of [env.AGENT_HUB_TABS_SOCKET, env.GHOSTTY_LAYOUT_SOCKET])
        spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore', env })
      rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    },
  }
}
