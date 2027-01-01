import { spawn, spawnSync } from 'node:child_process'
import { subscribe } from 'node:diagnostics_channel'
import { appendFileSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const OWNER = 'test-owner'
const STARTED = 'test-started'
const OURS = /^(?:dt\.|ah-)/
const INNER_TEMPS = ['', 'tmp']
const GONE_MS = 5000
const LOOK_MS = 20
const PARENT_MS = 1000
const TMUX_MS = 5000

/** @typedef {{ pid: number, parent: number, start: string }} Program */

const GONE = ['ENOENT', 'ESRCH', 'ENOTDIR']
const HIDDEN = [...GONE, 'EACCES']

/** @template T @template U @param {() => T} look @param {U} other @returns {T | U} */
function unlessGone(look, other, codes = GONE) {
  try {
    return look()
  } catch (err) {
    if (err instanceof Error && 'code' in err && codes.includes(String(err.code))) return other
    throw err
  }
}

const textOf = path => unlessGone(() => readFileSync(path, 'utf8'), '')
const namesIn = dir => unlessGone(() => readdirSync(dir), [])
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOOK_MS)

function place() {
  const isOwnProc = unlessGone(() => readlinkSync('/proc/self'), '', HIDDEN) === String(process.pid)
  return isOwnProc ? `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()} ${readlinkSync('/proc/self/ns/pid')}` : ''
}

/** @param {number | string} pid @returns {Program | null} */
function programAt(pid) {
  const stat = textOf(`/proc/${pid}/stat`)
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  return fields.length < 20 || 'ZX'.includes(fields[0]) ? null : { pid: Number(pid), parent: Number(fields[1]), start: fields[19] }
}

const isRunning = p => programAt(p.pid)?.start === p.start

/** @param {string} dir @returns {{ pid: number, start: string } | null} */
function ownerOf(dir) {
  const isMine = path => unlessGone(() => lstatSync(path).uid === process.getuid?.(), false)
  if (!unlessGone(() => lstatSync(dir).isDirectory(), false) || !isMine(dir) || !isMine(join(dir, OWNER))) return null
  const [, pid, start, where] = /^(\d+) (\d+) (\S+ \S+)\n$/.exec(textOf(join(dir, OWNER))) ?? []
  return where && where === place() ? { pid: Number(pid), start } : null
}

const isOver = dir => {
  const owner = ownerOf(dir)
  return owner !== null && !isRunning(owner)
}

const runsIn = dir => [dir, ...INNER_TEMPS.flatMap(t => namesIn(join(dir, t)).map(name => join(dir, t, name))).filter(ownerOf).flatMap(runsIn)]

function daemonOf(dir) {
  const pid = Number(textOf(join(dir, 'runtime', 'agent-hub', 'dominusd.pid')))
  const program = pid ? programAt(pid) : null
  const fds = `/proc/${pid}/fd`
  const opened = program ? unlessGone(() => readdirSync(fds).map(fd => unlessGone(() => readlinkSync(join(fds, fd)), '')), [], HIDDEN) : []
  return opened.some(path => path.startsWith(`${dir}/`)) ? program : null
}

function startedIn(dir) {
  const noted = textOf(join(dir, STARTED)).split('\n').map(line => line.split(' ')).map(([pid, start]) => ({ pid: Number(pid), start }))
  const owner = ownerOf(dir)
  return owner ? [owner, daemonOf(dir), ...noted].filter(p => p?.pid && isRunning(p)) : []
}

function withChildren(roots) {
  const all = namesIn('/proc').filter(name => /^\d+$/.test(name)).map(programAt).filter(p => p !== null)
  const found = new Set(roots.map(p => p.pid))
  for (const pid of found) for (const p of all) if (p.parent === pid) found.add(p.pid)
  return all.filter(p => found.has(p.pid))
}

function selfAndParents() {
  const line = new Set()
  for (let p = programAt(process.pid); p; p = programAt(p.parent)) line.add(p.pid)
  return line
}

export function endServers(dir, env = process.env) {
  const inside = join('tmux', `tmux-${process.getuid?.()}`)
  const folder = unlessGone(() => realpathSync(join(dir, inside)), '')
  if (!folder || folder !== join(realpathSync(dir), inside)) return
  const sockets = readdirSync(folder, { withFileTypes: true }).filter(f => f.isSocket())
  for (const { name } of sockets) spawnSync('tmux', ['-S', join(dir, inside, name), 'kill-server'], { stdio: 'ignore', env, timeout: TMUX_MS })
}

function endPrograms(dirs) {
  const spared = selfAndParents()
  const end = performance.now() + GONE_MS
  const seen = new Map()
  while (true) {
    for (const dir of dirs) endServers(dir)
    for (const p of withChildren(dirs.flatMap(startedIn))) if (!spared.has(p.pid)) seen.set(p.pid, p)
    const left = [...seen.values()].filter(isRunning)
    if (!left.length) return
    if (performance.now() > end) throw new Error(`still running: ${left.map(p => p.pid).join(', ')}`)
    for (const p of left) unlessGone(() => process.kill(p.pid, 'SIGKILL'), false)
    pause()
  }
}

function clear(dir) {
  const dirs = runsIn(dir)
  endPrograms(dirs)
  const remove = path => rmSync(path, { recursive: true, force: true, maxRetries: 3 })
  for (const name of namesIn(dir)) if (name !== OWNER) remove(join(dir, name))
  remove(dir)
}

export function sweep(temp) {
  for (const dir of namesIn(temp).filter(name => OURS.test(name)).map(name => join(temp, name))) {
    try {
      if (isOver(dir)) clear(dir)
    } catch (err) {
      console.error(`${dir}, left by a test run that ended, was not cleared: ${err instanceof Error ? err.message : err}`)
    }
  }
}

function claim(dir, pid) {
  const owner = programAt(pid)
  const where = place()
  if (owner && where) writeFileSync(join(dir, OWNER), `${pid} ${owner.start} ${where}\n`)
}

const open = new Set()
/** @type {import('node:child_process').ChildProcess | undefined} */
let keeper

const run = process.env.DOMINUS_TEST_RUN
const isTestFile = Boolean(process.env.NODE_TEST_CONTEXT)

/** @param {any} message */
function note({ process: child }) {
  child.once('spawn', () => {
    const p = programAt(child.pid)
    if (p) for (const dir of run ? [run, ...open] : open) unlessGone(() => appendFileSync(join(dir, STARTED), `${p.pid} ${p.start}\n`), undefined)
  })
}
if (isTestFile) subscribe('child_process', note)

function keep() {
  const temp = tmpdir()
  if (!run) sweep(temp)
  const args = [import.meta.filename, 'sweep', temp]
  const child = spawn('/bin/sh', ['-c', 'read -r _ || exec "$@"', 'sh', process.execPath, ...args], { detached: true, stdio: ['pipe', 'ignore', 'ignore'] })
  if (child.stdin instanceof Socket) child.stdin.unref()
  child.unref()
  process.on('exit', () => open.size || child.kill('SIGKILL'))
  if (!isTestFile) subscribe('child_process', note)
  const parent = process.ppid
  if (isTestFile) setInterval(() => process.ppid === parent || process.kill(process.pid, 'SIGKILL'), PARENT_MS).unref()
  return child
}

export function tie(dir) {
  if (!place()) return
  keeper ??= keep()
  claim(dir, process.pid)
  open.add(dir)
}

export const untie = dir => open.delete(dir)

if (import.meta.main) {
  const [what, dir, pid] = process.argv.slice(2)
  if (what === 'begin') {
    claim(dir, pid)
    sweep(dirname(dir))
  } else if (what === 'end') {
    const owner = ownerOf(dir)
    if (!owner || selfAndParents().has(owner.pid)) clear(dir)
  } else if (what === 'sweep') sweep(dir)
}
