// What the three watchers share: the [tag] event lines Claude Code's Monitor turns into
// notifications, the per-session state file under the cache folder, the lock
// that keeps one watcher per session, the failures a poll retries, a stop the
// user made from Monitors, and tray notes.

import { type Stats, closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { file } from '../../core/contract.ts'
import { readPlain, writeAtomic } from '../../core/json.ts'
import { type Logger, errCode } from '../../core/log.ts'
import { alivePid, procStart, readStat } from '../../core/procfs.ts'
import type { Settings } from '../../settings/catalog.ts'
import { load } from '../../settings/settings.ts'
import { writeNote } from '../notes.ts'
import { ApiError, TimeoutExpired } from './forge.ts'
import { PyError, cpLen, cpSlice, errFields, isDict, isOsError, item, iter, pyJson, pyMessage, pyName, pySplit, typeError, typeName, truthy, attributeError } from './py.ts'

// ------------------------------------------------------------ ending

// Ends a watcher's main with an exit code.
export class Exit extends Error {
  readonly code: number
  constructor(code: number) {
    super(`exit ${code}`)
    this.name = 'Exit'
    this.code = code
  }
}

// What must happen however the process ends (a lock let go, a child
// stopped): run on process.exit, which SIGTERM and a closed stdout reach.
const cleanups: (() => void)[] = []
let hooked = false
export function onExit(fn: () => void): () => void {
  if (!hooked) {
    hooked = true
    process.on('exit', () => {
      for (const f of cleanups.splice(0).reverse()) {
        try {
          f()
        } catch {
          // The process is ending: nothing is left to tell.
        }
      }
    })
  }
  cleanups.push(fn)
  return () => {
    const i = cleanups.indexOf(fn)
    if (i >= 0) cleanups.splice(i, 1)
  }
}

// SIGTERM ends the watcher through process.exit, so its cleanups run: the
// hub's Monitors, a re-arm taking over and Claude Code all stop a watcher
// with SIGTERM, and 143 is the shell's code for a process SIGTERM ended.
export function exitOnSigterm(log: Logger): void {
  process.on('SIGTERM', () => {
    log.info('watcher stopped', { signal: 15 })
    process.exit(143)
  })
}

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// ------------------------------------------------------------ events

export type Write = (line: string) => void
export type Emit = (tag: string, msg: unknown) => void

// One line on stdout, written whole before the next event, straight to the
// file descriptor: stdout is the Monitor's, and a line held in a buffer
// would reach it late. Nobody reading any more (the Monitor gone) ends the
// watcher, so it stops holding its lock.
export function stdoutWriter(log: Logger): Write {
  return line => {
    const buf = Buffer.from(`${line}\n`, 'utf8')
    let off = 0
    while (off < buf.length) {
      try {
        off += writeSync(1, buf, off)
      } catch (err) {
        if (errCode(err) === 'EAGAIN') {
          pause(5)
          continue
        }
        if (errCode(err) === 'EPIPE') {
          log.info('monitor gone')
          process.exit(0)
        }
        throw err
      }
    }
  }
}

// emit(tag, msg): one "[tag] msg" line, and the same event in the log. A
// check, job or workflow name is anyone's to write: a line break in one would
// put a made-up event on the next line of the stream.
export function emitter(log: Logger, write: Write): Emit {
  return (tag, msg) => {
    const text = (typeof msg === 'string' ? msg : String(msg)).replace(/[\r\n\x0b\x0c\x1c-\x1e\x85\u2028\u2029]+/gu, ' ')
    log.info('event', { tag, text })
    write(`[${tag}] ${text}`)
  }
}

// ------------------------------------------------------------ failures

// After the first [error], a failure still going on is told again this many
// times as many polls later, so a long outage isn't told only once.
export const ERROR_REPEAT = 10
// The seconds a watcher's first call waits before each try again while the
// network is out: a re-arm right after a laptop wakes often comes before the
// network, and [setup] then would end a watch of hours for a blip.
export const FIRST_CALL_WAITS: readonly number[] = [5, 10, 20, 40]
// A refusal: a 4xx but 429, and not a 403 that's GitHub's rate limit.
const CLIENT_ERROR = /^(?![\s\S]*rate limit)[\s\S]*\bHTTP 4(?!29)\d\d\b/i

// A failed call or the network.
export const isNetwork = (e: unknown): boolean => e instanceof ApiError || e instanceof TimeoutExpired || isOsError(e)
// A body of an unexpected shape, which is also how a bug in a watcher shows.
const SHAPES: ReadonlySet<string> = new Set(['ValueError', 'JSONDecodeError', 'KeyError', 'IndexError', 'TypeError', 'AttributeError'])
export const isShape = (e: unknown): boolean => (e instanceof PyError ? SHAPES.has(e.type) : e instanceof TypeError || e instanceof RangeError || e instanceof SyntaxError)
export const isRetryable = (e: unknown): boolean => isNetwork(e) || isShape(e)

export const sleepS = (seconds: number): Promise<void> => new Promise(resolve => setTimeout(resolve, seconds * 1000))
export type Sleep = (seconds: number) => Promise<void>

// call(), tried again after each of `waits` seconds while it fails on the
// network. The last failure is thrown. Anything else (auth, a reply of the
// wrong shape) is thrown at once.
export async function firstCall<T>(call: () => Promise<T>, log: Logger, waits: readonly number[] = FIRST_CALL_WAITS, sleep: Sleep = sleepS): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await call()
    } catch (err) {
      if (!(err instanceof ApiError || err instanceof TimeoutExpired)) throw err
      const wait = waits[i]
      // A refusal (404, 403, 422) won't pass by waiting. A rate limit may.
      if (wait === undefined || CLIENT_ERROR.test(err.message)) throw err
      log.warn('first call failed', { ...errFields(err), retry_ms: wait * 1000 })
      await sleep(wait)
    }
  }
}

// What [error] says after `failures` failed polls in a row.
export function failureText(failures: number, err: unknown): string {
  if (isNetwork(err)) return `API calls failed ${failures} polls in a row, still retrying: ${pyMessage(err)}`
  return `replies could not be read ${failures} polls in a row (a changed API, or a bug in the watcher), still retrying: ${pyName(err)}: ${pyMessage(err)}`
}

// Logs a failed poll, and tells [error] once failures reach errorAfter, then
// again every ERROR_REPEAT times that many.
export function pollFailed(emit: Emit, log: Logger, failures: number, errorAfter: number, err: unknown, message = 'poll failed'): void {
  log.warn(message, { failures, ...errFields(err) })
  if (failures === errorAfter || (failures > errorAfter && failures % (errorAfter * ERROR_REPEAT) === 0)) emit('error', failureText(failures, err))
}

// text on one line, cut to limit characters.
export function flat(text: unknown, limit: number): string {
  if (!truthy(text)) return ''
  if (typeof text !== 'string') throw attributeError(text, 'split')
  const one = pySplit(text).join(' ')
  return cpLen(one) <= limit ? one : `${cpSlice(one, limit - 1)}…`
}

// ------------------------------------------------------------ state

export type State = Record<string, unknown> & { events: Set<unknown> }

// True the first time key is seen in state.events, which keeps it.
export function once(state: State, key: string): boolean {
  if (state.events.has(key)) return false
  state.events.add(key)
  return true
}

// Where a watcher keeps a target's files: name, with any character outside
// `safe` made _, in the skill's folder under XDG_CACHE_HOME.
export function cacheBase(skill: string, name: string, safe = 'A-Za-z0-9_.-'): string {
  const root = process.env.XDG_CACHE_HOME ?? join(process.env.HOME ?? homedir(), '.cache')
  return join(root, skill, name.replace(new RegExp(`[^${safe}]`, 'gu'), '_'))
}

// Every session's files for one target: <base>.<session>.json, and a
// babysit's <base>.<session>.notes.json. A session id has no dot, so another
// target whose name only starts like this one's isn't taken for one of its
// sessions.
export function stateFiles(base: string): string[] {
  const name = basename(base)
  let names: string[]
  try {
    names = readdirSync(dirname(base))
  } catch {
    return []
  }
  return names
    .filter(f => f.length >= name.length + 6 && f.startsWith(`${name}.`) && f.endsWith('.json'))
    .filter(f => !f.slice(name.length + 1, -'.json'.length).replace(/\.notes$/, '').includes('.'))
    .map(f => join(dirname(base), f))
}

// The state file for this session. Other sessions' files for the same target,
// but those in keep, are removed, so a new session starts clean.
export function sessionState(base: string, session: string, keep: readonly string[] = []): string {
  const mine = `${base}.${session}.json`
  const kept = new Set([mine, ...keep])
  for (const old of stateFiles(base)) {
    if (kept.has(old)) continue
    try {
      unlinkSync(old)
    } catch (err) {
      if (errCode(err) !== 'ENOENT') throw err
    }
  }
  return mine
}

// The saved state, its `sets` lists back as sets. Null for none or one that
// can't be read.
export function loadState(path: string, sets: readonly string[] = ['events']): State | null {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isDict(data)) throw typeError(`'${typeName(data)}' object is not subscriptable`)
    for (const key of sets) data[key] = new Set(iter(item(data, key)))
    return data as State
  } catch {
    return null
  }
}

// sorted(): code point order for text, as Python sorts it.
export function pySorted(values: Iterable<unknown>): unknown[] {
  return [...values].sort((a, b) => {
    if (typeof a === 'number' && typeof b === 'number') return a - b
    if (typeof a === 'string' && typeof b === 'string') {
      const x = Array.from(a)
      const y = Array.from(b)
      for (let i = 0; i < Math.min(x.length, y.length); i++) {
        const d = (x[i].codePointAt(0) ?? 0) - (y[i].codePointAt(0) ?? 0)
        if (d) return d
      }
      return x.length - y.length
    }
    throw typeError(`'<' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`)
  })
}

// `data` marked with the Claude session writing it, so a file leads back to
// that session's transcript. Outside Claude it keeps the one it has.
export function stampSession(data: Record<string, unknown>): Record<string, unknown> {
  const session = process.env.CLAUDE_CODE_SESSION_ID
  return session ? { ...data, claude_session: session } : data
}

export function saveState(path: string, state: Record<string, unknown>, sets: readonly string[] = ['events']): void {
  mkdirSync(dirname(path), { recursive: true })
  const out: Record<string, unknown> = { ...state }
  for (const key of sets) out[key] = pySorted(iter(state[key]))
  writeAtomic(path, pyJson(stampSession(out)))
}

// ------------------------------------------------------------ locks

// A watcher's lock: a file made new (O_EXCL) holding its pid and the pid's
// start time, the start telling a live holder from a pid used again since.
// Node has no flock, so a holder that died leaves a file whose pid no
// longer runs, which the next taker clears.
// The lock folders are under ~/.cache, which a sandboxed agent can write: a
// link or FIFO put at the path is taken away, never opened through.
export type Held = { path: string; release: () => void }

const held = new Set<string>()
const startOf = (pid: number): string => {
  try {
    return procStart(readStat(pid))
  } catch {
    return ''
  }
}

function holder(text: string): { pid: number; start: string } | null {
  const m = /^(\d+)(?: (\d+))?\s*$/.exec(text)
  return m ? { pid: Number(m[1]), start: m[2] ?? '' } : null
}
const alive = (h: { pid: number; start: string }): boolean => alivePid(h.pid) && (!h.start || startOf(h.pid) === '' || startOf(h.pid) === h.start)

function drop(path: string): void {
  try {
    unlinkSync(path)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') throw err
  }
}

// The lock at `path`, or null while a live process holds it, this one
// included.
export function takeLock(path: string): Held | null {
  mkdirSync(dirname(path), { recursive: true })
  if (held.has(path)) return null
  for (let tries = 0; tries < 3; tries++) {
    try {
      const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
      try {
        writeSync(fd, `${process.pid} ${startOf(process.pid)}`)
      } finally {
        closeSync(fd)
      }
      held.add(path)
      let released = false
      const unhook = onExit(() => releaseLock(path))
      return {
        path,
        release: () => {
          if (released) return
          released = true
          unhook()
          releaseLock(path)
        },
      }
    } catch (err) {
      if (errCode(err) !== 'EEXIST') throw err
    }
    let st: Stats
    let text: string
    try {
      st = lstatSync(path)
      if (!st.isFile()) {
        drop(path)
        continue
      }
      text = readPlain(path)
    } catch (err) {
      if (errCode(err) === 'ENOENT') continue
      throw err
    }
    const h = holder(text)
    if (h && alive(h)) return null
    // Empty and new: another taker is between making it and writing to it.
    if (!text && Date.now() - st.mtimeMs < 2000) return null
    drop(path)
  }
  return null
}

function releaseLock(path: string): void {
  held.delete(path)
  try {
    if (holder(readFileSync(path, 'utf8'))?.pid === process.pid) unlinkSync(path)
  } catch {
    // Gone already, or another's since: nothing of ours to remove.
  }
}

// Whether a live process holds the lock at `path`, checked without taking it.
export function lockHeld(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    const h = holder(readPlain(path))
    return h !== null && alive(h)
  } catch {
    return false
  }
}

// ------------------------------------------------------------ stops

// A stop request the session never re-armed for must not block a watch
// started later.
export const MAX_AGE = 3600

// shlex.split(): POSIX quoting, or null for a line it can't split.
export function shlexSplit(line: string): string[] | null {
  const words: string[] = []
  let word = ''
  let inWord = false
  let quote: "'" | '"' | null = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote === "'") {
      if (c === "'") quote = null
      else word += c
    } else if (quote === '"') {
      if (c === '"') quote = null
      else if (c === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) word += line[++i]
      else word += c
    } else if (c === "'" || c === '"') {
      quote = c
      inWord = true
    } else if (c === '\\') {
      if (i + 1 >= line.length) return null
      word += line[++i]
      inWord = true
    } else if (' \t\r\n'.includes(c)) {
      if (inWord) words.push(word)
      word = ''
      inWord = false
    } else {
      word += c
      inWord = true
    }
  }
  if (quote) return null
  if (inWord) words.push(word)
  return words
}

// args less each option in `ignore` and its value (--since X, --since=X).
function without(args: readonly string[], ignore: readonly string[]): string[] {
  const out: string[] = []
  let skip = false
  for (const a of args) {
    if (skip) {
      skip = false
      continue
    }
    if (ignore.includes(a)) {
      skip = true
      continue
    }
    if (ignore.includes(a.split('=')[0])) continue
    out.push(a)
  }
  return out
}

// Whether `command` (a shell line) runs this watcher with these args, the
// options in `ignore` aside: a re-arm may give them new values. argv[0] is
// the command's name as a skill writes it (dominus-watch-pr).
export function runs(command: string, argv: readonly string[], ignore: readonly string[] = []): boolean {
  const words = shlexSplit(command)
  if (!words) return false
  const script = basename(argv[0] ?? '')
  const rest = without(argv.slice(1), ignore)
  return words.some((w, i) => {
    if (basename(w) !== script) return false
    const after = without(words.slice(i + 1), ignore).slice(0, rest.length)
    return after.length === rest.length && after.every((x, j) => x === rest[j])
  })
}

// True once for each stop the user made from Monitors on this session's
// watch with these args. The hub ends the watcher's process, which the
// session can't tell from a Monitor timeout, and leaves a request holding
// the monitor's command (markStopped in agents/client.ts): taking it means
// a start the user asks for later runs.
export function stoppedByUser(argv: readonly string[], log: Logger, now: () => number = () => Date.now() / 1000, ignore: readonly string[] = []): boolean {
  const session = process.env.CLAUDE_CODE_SESSION_ID
  if (!session) return false
  const folder = file('stopRequests')
  let names: string[]
  try {
    names = readdirSync(folder)
      .filter(n => n.startsWith(`${session}.`))
      .sort()
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('stop requests unreadable', { path: folder, ...errFields(err) })
    return false
  }
  for (const name of names) {
    const path = join(folder, name)
    let age: number
    let command: string
    try {
      age = now() - statSync(path).mtimeMs / 1000
      command = readFileSync(path, 'utf8')
    } catch (err) {
      if (errCode(err) !== 'ENOENT') log.warn('stop request unreadable', { path, ...errFields(err) })
      continue
    }
    if (age <= MAX_AGE && !runs(command, argv, ignore)) continue
    try {
      drop(path)
    } catch (err) {
      log.warn('stop request not removed', { path, ...errFields(err) })
    }
    if (age <= MAX_AGE) {
      log.info('watch not restarted', { id: name, path })
      return true
    }
  }
  return false
}

// ------------------------------------------------------------ notes and settings

// A Needs-you row in the Agents tray for this session and pane. One that
// can't be written is logged and dropped, so the watch it reports on goes on.
export function trayNote(title: string, message: string, log: Logger): boolean {
  try {
    writeNote(title, message, { session: process.env.CLAUDE_CODE_SESSION_ID ?? '', pane: process.env.TMUX_PANE ?? '', pid: process.pid, tmux: process.env.TMUX ?? '' })
  } catch (err) {
    log.warn('tray note failed', { title, ...errFields(err) })
    return false
  }
  log.info('tray note written', { title })
  return true
}

// The hub's Settings, read on each call so a change reaches a running watch.
export const settings = (): Settings => load()
