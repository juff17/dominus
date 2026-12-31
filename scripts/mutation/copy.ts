import { execFileSync, spawn } from 'node:child_process'
import { cpSync, lstatSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { ROOT, trackedPaths } from '../files.ts'

type Outcome = 'passed' | 'failed' | 'timed out'
export type Copy = { write: (file: string, text: string) => void; run: (test: string, ms: number, coverage?: string) => Promise<{ outcome: Outcome; out: string }>; root: string }

const MODULES = ['node_modules', 'desktop/node_modules']
const KEPT = ['PATH', 'USER', 'LOGNAME', 'SHELL', 'SANDBOX_RUNTIME']

const running = new Set<number>()

function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ESRCH')) throw err
  }
}

export function killAll(): void {
  for (const pid of running) killGroup(pid)
}

const isThere = (path: string): boolean => lstatSync(join(ROOT, path), { throwIfNoEntry: false }) !== undefined

export function makeCopy(dir: string): Copy {
  const repo = join(dir, 'repo')
  for (const path of trackedPaths().filter(p => !MODULES.includes(p) && isThere(p))) cpSync(join(ROOT, path), join(repo, path), { recursive: true, verbatimSymlinks: true, force: true })
  for (const modules of MODULES) symlinkSync(join(ROOT, modules), join(repo, modules))
  execFileSync('git', ['init', '-q'], { cwd: repo, timeout: 60_000 })
  const world = join(dir, 'world')
  const folder = (name: string): string => {
    const path = join(world, name)
    mkdirSync(path, { recursive: true, mode: 0o700 })
    return path
  }
  const kept = Object.fromEntries(KEPT.flatMap(name => (process.env[name] === undefined ? [] : [[name, process.env[name]]])))
  const run = async (test: string, ms: number, coverage?: string): Promise<{ outcome: Outcome; out: string }> => {
    rmSync(world, { recursive: true, force: true })
    const env = {
      ...kept,
      LANG: 'C.UTF-8',
      TZ: 'UTC',
      HOME: folder('home'),
      XDG_RUNTIME_DIR: folder('run'),
      TMPDIR: folder('tmp'),
      AGENT_HUB_LOG_DIR: folder('logs'),
      AGENT_HUB_PROMPTS: join(world, 'prompts'),
      AGENT_HUB_SETTINGS: join(world, 'settings.json'),
      DOMINUS_TEST_ENV_SLOTS: join(world, 'test-env-slots'),
      DOMINUS_KEYRING: 'off',
      ...(coverage ? { NODE_V8_COVERAGE: coverage } : {}),
    }
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--max-old-space-size=1024', '--test', '--test-reporter=dot', test], { cwd: repo, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = ''
      let late = false
      const take = (text: string): void => {
        if (out.length < 20_000) out += text
      }
      child.stdout.setEncoding('utf8').on('data', take)
      child.stderr.setEncoding('utf8').on('data', take)
      const { pid } = child
      if (pid !== undefined) running.add(pid)
      const timer = setTimeout(() => {
        late = true
        if (pid !== undefined) killGroup(pid)
      }, ms)
      child.on('error', reject)
      child.on('exit', () => {
        clearTimeout(timer)
        if (pid === undefined) return
        killGroup(pid)
        running.delete(pid)
      })
      child.on('close', code => {
        resolve({ outcome: late ? 'timed out' : code === 0 ? 'passed' : 'failed', out })
      })
    })
  }
  const write = (file: string, text: string): void => {
    mkdirSync(dirname(join(repo, file)), { recursive: true })
    writeFileSync(join(repo, file), text)
  }
  return { write, run, root: repo }
}
