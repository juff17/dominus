// The watcher tests' sandbox: a temp folder with fake gh and glab on PATH
// (fake-forge.mjs), only git
// beside them, and HOME, the XDG folders and Settings inside it. Nothing
// reaches the network, the real CLIs, or your approvals, notes, cache or
// settings.

import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const FIXTURES = dirname(fileURLToPath(import.meta.url))
export const fixture = (name: string): Record<string, unknown> => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8')) as Record<string, unknown>

export const GH_SHA = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'
export const GL_SHA = '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c'
export const GH_URL = 'https://github.com/u/gad/pull/91'
export const GL_URL = 'https://gitlab.com/grp/sub/gad/-/merge_requests/91'
export const GL_PROJ = 'projects/grp%2Fsub%2Fgad'

export type Call = { cli: string; method: string; path: string; argv: string[] }

export type Box = {
  root: string
  bin: string
  tools: string
  cache: string
  run: string
  settings: string
  env: (extra?: Record<string, string | undefined>) => Record<string, string>
  routes: (r: Record<string, unknown>) => void
  calls: () => Call[]
  paths: () => [string, string, string][]
  resetCalls: () => void
  clone: (...remotes: [string, string][]) => string
  // Swaps process.env for the box's until the returned function is called.
  apply: (extra?: Record<string, string | undefined>) => () => void
  cleanup: () => void
}

const which = (cmd: string): string => spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' }).stdout.trim()

export function box(name = 'watchers'): Box {
  const root = mkdtempSync(join(tmpdir(), `dominus-${name}-`))
  for (const d of ['bin', 'tools', 'home', 'run', 'cache', 'state']) mkdirSync(join(root, d))
  const bin = join(root, 'bin')
  const tools = join(root, 'tools')
  const fake = `#!${process.execPath}\n${readFileSync(join(FIXTURES, 'fake-forge.mjs'), 'utf8')}`
  for (const cli of ['gh', 'glab']) {
    writeFileSync(join(bin, cli), fake)
    chmodSync(join(bin, cli), 0o755)
  }
  // Only git, so the real gh, glab or docker in /usr/bin are never found.
  const git = which('git')
  if (git) symlinkSync(git, join(tools, 'git'))
  const log = join(root, 'calls.jsonl')
  const routesFile = join(root, 'routes.json')
  const settings = join(root, 'settings.json')
  const env = (extra: Record<string, string | undefined> = {}): Record<string, string> => {
    const all: Record<string, string | undefined> = {
      PATH: `${bin}:${tools}`,
      HOME: join(root, 'home'),
      LANG: 'C.UTF-8',
      XDG_RUNTIME_DIR: join(root, 'run'),
      XDG_CACHE_HOME: join(root, 'cache'),
      XDG_STATE_HOME: join(root, 'state'),
      AGENT_HUB_SETTINGS: settings,
      AGENT_HUB_LOG_DIR: process.env.AGENT_HUB_LOG_DIR ?? join(root, 'state', 'agent-hub', 'logs'),
      FAKE_LOG: log,
      FAKE_ROUTES: routesFile,
      GIT_CONFIG_NOSYSTEM: '1',
      ...extra,
    }
    return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined))
  }
  let clones = 0
  return {
    root,
    bin,
    tools,
    cache: join(root, 'cache'),
    run: join(root, 'run'),
    settings,
    env,
    routes: r => writeFileSync(routesFile, JSON.stringify(r)),
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Call) : []),
    paths() {
      return this.calls().map(c => [c.cli, c.method, c.path] as [string, string, string])
    },
    resetCalls: () => rmSync(log, { force: true }),
    clone(...remotes) {
      const path = join(root, `clone${++clones}`)
      mkdirSync(path)
      const e = env()
      spawnSync('git', ['init', '-q', path], { env: e })
      for (const [n, url] of remotes) spawnSync('git', ['-C', path, 'remote', 'add', n, url], { env: e })
      return path
    },
    apply(extra = {}) {
      const saved = { ...process.env }
      for (const k of Object.keys(process.env)) delete process.env[k]
      Object.assign(process.env, env(extra))
      return () => {
        for (const k of Object.keys(process.env)) delete process.env[k]
        Object.assign(process.env, saved)
      }
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

// Lines written by a watcher under test.
export function capture(): { write: (line: string) => void; lines: string[] } {
  const lines: string[] = []
  return { write: line => void lines.push(line), lines }
}
