import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const REPO = join(HERE, '..')
export const CONF = join(REPO, 'backend')
export const BIN = join(CONF, 'bin')
export const GHOSTTY = join(REPO, 'ghostty')

export const failure = (fix, found) => `${fix}\n${found.map(f => `  ${f}`).join('\n')}`

let serial = 0
let socketProbe

export function socketsBlocked() {
  socketProbe ??= probeSockets()
  return socketProbe
}

export function listening(server, path) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve(undefined)
    })
  })
}

async function probeSockets() {
  if (process.env.SANDBOX_RUNTIME !== '1' || process.env.CI === 'true') return false
  const dir = mkdtempSync(join(tmpdir(), 'socket-probe-'))
  const server = createServer()
  try {
    await listening(server, join(dir, 'probe.sock'))
    await new Promise(resolve => server.close(resolve))
    return false
  } catch (err) {
    if (!(err instanceof Error) || !('code' in err) || err.code !== 'EPERM') return false
    return 'Unix sockets are blocked in the Claude Code sandbox (listen EPERM), run ./test.sh outside it to cover this'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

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
    DOMINUS_JOBS_SOCKET: `test-jobs-${tag}`,
    GHOSTTY_TABS_SOCKET: `test-tabs-${tag}`,
    GHOSTTY_LAYOUT_SOCKET: `test-layout-${tag}`,
    GHOSTTY_LOG_DIR: join(state, 'ghostty-layout', 'logs'),
    TODO_FILE: join(state, 'agent-hub', 'todos.json'),
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: 'C.UTF-8',
    PATH: process.env.PATH,
    TZ: 'UTC',
    TMPDIR: dir('tmp'),
    TMUX_TMPDIR: dir('tmux'),
    DOMINUS_ENV_FILE: join(root, '.env'),
    DOMINUS_KEYRING: 'off',
    DOMINUS_MCP_PORT: '0',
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
      for (const socket of [env.AGENT_HUB_TABS_SOCKET, env.DOMINUS_JOBS_SOCKET, env.GHOSTTY_LAYOUT_SOCKET])
        spawnSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore', env })
      rmSync(root, { recursive: true, force: true, maxRetries: 3 })
    },
  }
}
