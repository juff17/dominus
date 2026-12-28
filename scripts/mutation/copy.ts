import { execFileSync, spawn } from 'node:child_process'
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { ROOT, trackedPaths } from '../files.ts'

export type Outcome = 'passed' | 'failed' | 'timed out'
export type Copy = { write: (file: string, text: string) => void; run: (test: string, ms: number, coverage?: string) => Promise<{ outcome: Outcome; out: string }>; root: string }

const MODULES = ['node_modules', 'desktop/node_modules']
const KEPT = ['PATH', 'USER', 'LOGNAME', 'SHELL', 'SANDBOX_RUNTIME']

export function makeCopy(dir: string): Copy {
  const repo = join(dir, 'repo')
  for (const path of trackedPaths().filter(p => !MODULES.includes(p))) cpSync(join(ROOT, path), join(repo, path), { recursive: true, verbatimSymlinks: true, force: true })
  for (const modules of MODULES) symlinkSync(join(ROOT, modules), join(repo, modules))
  execFileSync('git', ['init', '-q'], { cwd: repo })
  const folder = (name: string): string => {
    const path = join(dir, name)
    mkdirSync(path, { recursive: true, mode: 0o700 })
    return path
  }
  const kept = Object.fromEntries(KEPT.flatMap(name => (process.env[name] === undefined ? [] : [[name, process.env[name]]])))
  const run = async (test: string, ms: number, coverage?: string): Promise<{ outcome: Outcome; out: string }> => {
    for (const name of ['home', 'run', 'tmp']) rmSync(join(dir, name), { recursive: true, force: true })
    const env = {
      ...kept,
      LANG: 'C.UTF-8',
      TZ: 'UTC',
      HOME: folder('home'),
      XDG_RUNTIME_DIR: folder('run'),
      TMPDIR: folder('tmp'),
      AGENT_HUB_LOG_DIR: folder('logs'),
      AGENT_HUB_PROMPTS: join(dir, 'prompts'),
      AGENT_HUB_SETTINGS: join(dir, 'settings.json'),
      DOMINUS_TEST_ENV_SLOTS: join(dir, 'test-env-slots'),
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
      const killGroup = (): void => {
        late = true
        if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
      }
      const timer = setTimeout(killGroup, ms)
      child.on('error', reject)
      child.on('close', code => {
        clearTimeout(timer)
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
