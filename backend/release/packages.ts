import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { readJsonFile, rec, str } from '../core/json.ts'
import { errorMessage, logger } from '../core/log.ts'

const log = logger('dominus')

const COMMAND_MS = 5 * 60_000
const LEFTOVER_MS = 60 * 60_000
const STAGE = '.packages-'
const OLD = 'old'
const MARK = join('node_modules', '.package-lock.json')
const SETUP = 'npm run setup in the checkout'

type Part = { path: string; name: string; args: string[]; fix: string; hasElectron?: boolean; isNeeded?: boolean }
type Say = (line: string) => void
type Staged = { dir: string; stage: string; part: Part }

const PARTS: Part[] = [
  { path: '', name: 'the checkout', args: [], fix: SETUP, isNeeded: true },
  { path: 'desktop', name: 'desktop/', args: [], fix: SETUP, hasElectron: true },
  { path: 'plugins/diagram-pane', name: 'plugins/diagram-pane/', args: ['--omit=dev'], fix: 'npm ci --omit=dev in plugins/diagram-pane' },
]

export function packagesCurrent(dir: string): boolean {
  const installed = statSync(join(dir, MARK), { throwIfNoEntry: false })
  const lockfile = statSync(join(dir, 'package-lock.json'), { throwIfNoEntry: false })
  return !!installed && !!lockfile && installed.mtimeMs >= lockfile.mtimeMs
}

export function packagesMissing(dir: string): string[] {
  const wanted = rec(rec(readJsonFile(join(dir, 'package.json'), log)).dependencies)
  return Object.keys(wanted).filter(name => str(rec(readJsonFile(join(dir, 'node_modules', name, 'package.json'), log)).version) !== wanted[name])
}

const isStale = (dir: string, { isNeeded }: Part): boolean =>
  existsSync(join(dir, 'package-lock.json')) && (existsSync(join(dir, 'node_modules')) ? !packagesCurrent(dir) : isNeeded === true && packagesMissing(dir).length > 0)

function reasonIn(stderr: string): string {
  const lines = stderr
    .split('\n')
    .filter(l => !/^npm warn/i.test(l))
    .map(l => l.replace(/^npm (error|ERR!)/, '').trim())
    .filter(l => l && !/^(code|syscall|errno|path|dest|command|at) /.test(l))
  return (lines.find(l => l.includes('Error: ')) ?? lines[0] ?? '').slice(0, 300)
}

function run(cmd: string, args: string[], cwd: string): void {
  const env = { ...process.env, PATH: `${process.env.PATH ?? ''}:${dirname(process.execPath)}` }
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: COMMAND_MS, stdio: ['ignore', 'ignore', 'pipe'] })
  if (r.status === 0) return
  log.error('package command failed', { cmd: [cmd, ...args], path: cwd, exit: r.status, err: r.error?.message || r.stderr.trim().slice(-2000) })
  throw new Error(r.error?.message || reasonIn(r.stderr) || `exit ${r.status}`)
}

function dropStage(stage: string): void {
  try {
    rmSync(stage, { recursive: true, force: true })
  } catch (err) {
    log.warn('leftover packages not removed', { path: stage, err: errorMessage(err) })
  }
}

function clearLeftovers(dir: string): void {
  const live = join(dir, 'node_modules')
  for (const name of readdirSync(dir).filter(n => n.startsWith(STAGE))) {
    const stage = join(dir, name)
    try {
      if (!existsSync(live) && existsSync(join(stage, OLD))) {
        renameSync(join(stage, OLD), live)
        log.warn('old packages put back', { path: dir })
      }
      if (Date.now() - statSync(stage).mtimeMs > LEFTOVER_MS) dropStage(stage)
    } catch (err) {
      log.warn('leftover packages not cleared', { path: stage, err: errorMessage(err) })
    }
  }
}

function install(dir: string, part: Part): string {
  const stage = mkdtempSync(join(dir, STAGE))
  try {
    const lockedAt = Math.ceil(statSync(join(dir, 'package-lock.json')).mtimeMs) + 1
    for (const file of ['package.json', 'package-lock.json', '.npmrc']) if (existsSync(join(dir, file))) copyFileSync(join(dir, file), join(stage, file))
    run('npm', ['ci', ...part.args, '--no-audit', '--no-fund'], stage)
    if (part.hasElectron) run(process.execPath, [join('node_modules', 'electron', 'install.js')], stage)
    utimesSync(join(stage, MARK), lockedAt / 1000, lockedAt / 1000)
    return stage
  } catch (err) {
    dropStage(stage)
    throw err
  }
}

export function stagePackages(checkout: string, say: Say, { onlyNeeded = false } = {}): Staged[] {
  const staged: Staged[] = []
  for (const part of PARTS.filter(p => p.isNeeded || !onlyNeeded)) {
    const dir = join(checkout, part.path)
    if (!existsSync(dir)) continue
    const t0 = Date.now()
    try {
      clearLeftovers(dir)
      if (!isStale(dir, part)) continue
      say(`  installing the npm packages of ${part.name}: its lockfile changed`)
      staged.push({ dir, stage: install(dir, part), part })
      log.info('packages installed', { path: dir, ms: Date.now() - t0 })
    } catch (err) {
      log.error('packages not installed', { path: dir, err: errorMessage(err), ms: Date.now() - t0 })
      say(`  couldn’t install the npm packages of ${part.name}, so the old ones stay: ${errorMessage(err)}. Run ${part.fix}.`)
    }
  }
  return staged
}

function swap({ dir, stage }: Staged): void {
  const live = join(dir, 'node_modules')
  const old = join(stage, OLD)
  if (!existsSync(live)) {
    renameSync(join(stage, 'node_modules'), live)
    return
  }
  renameSync(live, old)
  try {
    renameSync(join(stage, 'node_modules'), live)
  } catch (err) {
    try {
      renameSync(old, live)
    } catch (backErr) {
      log.error('old packages not put back', { path: old, err: errorMessage(backErr) })
    }
    throw err
  }
}

export function swapPackages(staged: Staged[], say: Say): void {
  for (const one of staged) {
    const { dir, stage, part } = one
    try {
      if (!packagesCurrent(dir)) swap(one)
      log.info('packages switched', { path: dir })
    } catch (err) {
      log.error('packages not switched', { path: dir, err: errorMessage(err) })
      say(`  couldn’t switch to the new npm packages of ${part.name}: ${errorMessage(err)}. Run ${part.fix}.`)
    }
    if (existsSync(join(dir, 'node_modules'))) dropStage(stage)
  }
}
