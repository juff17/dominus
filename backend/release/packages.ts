import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { errorMessage, logger } from '../core/log.ts'

const log = logger('dominus')

const NPM_MS = 5 * 60_000
const LEFTOVER_MS = 60 * 60_000
const STAGE = '.packages-'

type Part = { path: string; name: string; args: string[]; hasElectron?: boolean }
type Say = (line: string) => void
type Staged = { dir: string; stage: string; name: string }

const PARTS: Part[] = [
  { path: '', name: 'the checkout', args: [] },
  { path: 'desktop', name: 'desktop/', args: [], hasElectron: true },
  { path: 'plugins/diagram-pane', name: 'plugins/diagram-pane/', args: ['--omit=dev'] },
]

export function packagesCurrent(dir: string): boolean {
  const installed = statSync(join(dir, 'node_modules', '.package-lock.json'), { throwIfNoEntry: false })
  const lockfile = statSync(join(dir, 'package-lock.json'), { throwIfNoEntry: false })
  return !!installed && !!lockfile && installed.mtimeMs >= lockfile.mtimeMs
}

const isStale = (dir: string): boolean => existsSync(join(dir, 'node_modules')) && existsSync(join(dir, 'package-lock.json')) && !packagesCurrent(dir)

function run(cmd: string, args: string[], cwd: string): void {
  const env = { ...process.env, PATH: `${process.env.PATH ?? ''}:${dirname(process.execPath)}` }
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: NPM_MS, stdio: ['ignore', 'ignore', 'pipe'] })
  if (r.status !== 0) throw new Error((r.error?.message || r.stderr || `exit ${r.status}`).trim().slice(0, 500))
}

function dropLeftovers(dir: string): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (name.startsWith(STAGE) && Date.now() - statSync(path).mtimeMs > LEFTOVER_MS) rmSync(path, { recursive: true, force: true })
  }
}

function dropStage(stage: string): void {
  try {
    rmSync(stage, { recursive: true, force: true })
  } catch (err) {
    log.warn('old packages not removed', { path: stage, err: errorMessage(err) })
  }
}

function install(dir: string, part: Part): string {
  const stage = mkdtempSync(join(dir, STAGE))
  try {
    for (const file of ['package.json', 'package-lock.json', '.npmrc']) if (existsSync(join(dir, file))) copyFileSync(join(dir, file), join(stage, file))
    run('npm', ['ci', ...part.args, '--no-audit', '--no-fund'], stage)
    if (part.hasElectron) run(process.execPath, [join('node_modules', 'electron', 'install.js')], stage)
    return stage
  } catch (err) {
    dropStage(stage)
    throw err
  }
}

export function stagePackages(checkout: string, say: Say): Staged[] {
  const staged: Staged[] = []
  for (const part of PARTS) {
    const dir = join(checkout, part.path)
    if (!existsSync(dir)) continue
    const t0 = Date.now()
    try {
      dropLeftovers(dir)
      if (!isStale(dir)) continue
      say(`  installing the npm packages of ${part.name}: its lockfile changed`)
      staged.push({ dir, stage: install(dir, part), name: part.name })
      log.info('packages installed', { path: dir, ms: Date.now() - t0 })
    } catch (err) {
      log.error('packages not installed', { path: dir, err: errorMessage(err), ms: Date.now() - t0 })
      say(`  couldn’t install the npm packages of ${part.name}, so the old ones stay: ${errorMessage(err).split('\n')[0]}. Run npm run setup in the checkout.`)
    }
  }
  return staged
}

function swap({ dir, stage }: Staged): void {
  const live = join(dir, 'node_modules')
  const old = join(stage, 'old')
  renameSync(live, old)
  try {
    renameSync(join(stage, 'node_modules'), live)
  } catch (err) {
    renameSync(old, live)
    throw err
  }
}

export function swapPackages(staged: Staged[], say: Say): void {
  for (const one of staged) {
    try {
      if (!packagesCurrent(one.dir)) swap(one)
      log.info('packages switched', { path: one.dir })
    } catch (err) {
      log.error('packages not switched', { path: one.dir, err: errorMessage(err) })
      say(`  couldn’t switch to the new npm packages of ${one.name}: ${errorMessage(err)}. Run npm run setup in the checkout.`)
      continue
    }
    dropStage(one.stage)
  }
}
