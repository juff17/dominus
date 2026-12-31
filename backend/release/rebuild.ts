import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { signaled } from '../agents/lifetime.ts'
import { logger } from '../core/log.ts'
import { within } from '../core/within.ts'

const log = logger('dominus')
const REBUILD_MS = 5 * 60_000
const LAST_WORDS_MS = 1000

export async function rebuildApp(dir: string, say: (line: string) => void, limitMs = REBUILD_MS): Promise<boolean> {
  const desktop = join(dir, 'desktop')
  const packages = join(desktop, 'node_modules')
  if (!existsSync(packages)) {
    log.error('desktop not rebuilt', { path: packages, err: 'node_modules is missing' })
    say(`  skipped the rebuild: ${packages} is missing (run ./install.sh --desktop)`)
    return false
  }
  say('  rebuilding the desktop app from the checkout')
  const started = performance.now()
  const child = spawn(process.execPath, ['build.mjs'], { cwd: desktop, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  child.stdout.on('data', (d: Buffer) => void process.stdout.write(d))
  child.stderr.on('data', (d: Buffer) => {
    err = `${err}${d}`.slice(-2000)
    process.stderr.write(d)
  })
  const closed = once(child, 'close')
  const ended = once(child, 'exit')
  if (!(await within(limitMs, ended))) {
    say(`  the rebuild took over ${Math.round(limitMs / 60_000)} minutes, so it was stopped. The app opens as it was built before.`)
    if (child.pid) signaled(-child.pid, 'SIGKILL')
  }
  const [exit] = await ended
  await within(LAST_WORDS_MS, closed)
  child.stdout.destroy()
  child.stderr.destroy()
  const ms = Math.round(performance.now() - started)
  if (exit === 0) log.info('desktop rebuilt', { ms })
  else log.error('desktop not rebuilt', { exit, ms, err })
  return exit === 0
}
