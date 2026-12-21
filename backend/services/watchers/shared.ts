import { type Stats, closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, unlinkSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { file } from '../../core/contract.ts'
import { readPlain, writeAtomic } from '../../core/json.ts'
import { type Logger, errCode, errorMessage, logger, warnOnce } from '../../core/log.ts'
import { alivePid, ofProcess, procStart, readStat } from '../../core/procfs.ts'
import type { Settings } from '../../settings/catalog.ts'
import { load } from '../../settings/settings.ts'
import { type NoteMore, writeNote } from '../notes.ts'
import { ApiError } from '../../core/forge.ts'
import { ShapeError, cut, isDict, length, show } from './reply.ts'

export class Exit extends Error {
  readonly code: number
  constructor(code: number) {
    super(`exit ${code}`)
    this.name = 'Exit'
    this.code = code
  }
}

const cleanups: (() => void)[] = []
let hooked = false
export function onExit(fn: () => void): () => void {
  if (!hooked) {
    hooked = true
    process.on('exit', () => {
      for (const f of cleanups.splice(0).reverse()) {
        try {
          f()
        } catch (err) {
          log.warn('exit cleanup failed', { err })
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

export function exitOnSigterm(log: Logger): void {
  process.on('SIGTERM', () => {
    log.info('watcher stopped', { signal: 15 })
    process.exit(143)
  })
}

const pause = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

export type Write = (line: string) => void
export type Emit = (tag: string, msg: unknown) => void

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

export function emitter(log: Logger, write: Write): Emit {
  return (tag, msg) => {
    const text = (typeof msg === 'string' ? msg : String(msg)).replace(/[\r\n\x0b\x0c\x1c-\x1e\x85\u2028\u2029]+/gu, ' ')
    log.info('event', { tag, text })
    write(`[${tag}] ${text}`)
  }
}

export const ERROR_REPEAT = 10
export const FIRST_CALL_WAITS: readonly number[] = [5, 10, 20, 40]
const CLIENT_ERROR = /^(?![\s\S]*rate limit)[\s\S]*\bHTTP 4(?!29)\d\d\b/i

export const errFields = (e: unknown): { err: string } => ({ err: errorMessage(e) })

export const isSystemError = (e: unknown): boolean => {
  const code = errCode(e)
  return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code)
}

export const isNetwork = (e: unknown): boolean => e instanceof ApiError || isSystemError(e)
export const isShape = (e: unknown): boolean => e instanceof ShapeError || e instanceof TypeError || e instanceof RangeError || e instanceof SyntaxError
export const isRetryable = (e: unknown): boolean => isNetwork(e) || isShape(e)

export const sleepS = (seconds: number): Promise<void> => new Promise(resolve => setTimeout(resolve, seconds * 1000))
export type Sleep = (seconds: number) => Promise<void>

export async function firstCall<T>(call: () => Promise<T>, log: Logger, waits: readonly number[] = FIRST_CALL_WAITS, sleep: Sleep = sleepS): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await call()
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      const wait = waits[i]
      if (wait === undefined || CLIENT_ERROR.test(err.message)) throw err
      log.warn('first call failed', { ...errFields(err), retry_ms: wait * 1000 })
      await sleep(wait)
    }
  }
}

export function failureText(failures: number, err: unknown): string {
  if (isNetwork(err)) return `API calls failed ${failures} polls in a row, still retrying: ${errorMessage(err)}`
  return `replies could not be read ${failures} polls in a row (a changed API, or a bug in the watcher), still retrying: ${errorMessage(err)}`
}

export function pollFailed(emit: Emit, log: Logger, failures: number, errorAfter: number, err: unknown, message = 'poll failed'): void {
  log.warn(message, { failures, ...errFields(err) })
  if (failures === errorAfter || (failures > errorAfter && failures % (errorAfter * ERROR_REPEAT) === 0)) emit('error', failureText(failures, err))
}

export function flat(text: unknown, limit: number): string {
  if (!text) return ''
  const one = show(text).split(/\s+/).filter(Boolean).join(' ')
  return length(one) <= limit ? one : `${cut(one, limit - 1)}…`
}

export type State = Record<string, unknown> & { events: Set<unknown> }

export function once(state: State, key: string): boolean {
  if (state.events.has(key)) return false
  state.events.add(key)
  return true
}

export function cacheBase(skill: string, name: string, safe = 'A-Za-z0-9_.-'): string {
  const root = process.env.XDG_CACHE_HOME ?? join(process.env.HOME ?? homedir(), '.cache')
  return join(root, skill, name.replace(new RegExp(`[^${safe}]`, 'gu'), '_'))
}

export function stateFiles(base: string): string[] {
  const name = basename(base)
  let names: string[]
  try {
    names = readdirSync(dirname(base))
  } catch (err) {
    warnOnce(log, 'watch states unreadable', err, { path: dirname(base) })
    return []
  }
  return names
    .filter(f => f.length >= name.length + 6 && f.startsWith(`${name}.`) && f.endsWith('.json'))
    .filter(f => !f.slice(name.length + 1, -'.json'.length).replace(/\.notes$/, '').includes('.'))
    .map(f => join(dirname(base), f))
}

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

const log = logger('watch_state')

export function loadState(path: string, sets: readonly string[] = ['events']): State | null {
  try {
    const data: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (!isDict(data)) return null
    for (const key of sets) {
      if (!Array.isArray(data[key])) return null
      data[key] = new Set(data[key])
    }
    return data as State
  } catch (err) {
    warnOnce(log, 'watch state unreadable, so it starts afresh', err, { path })
    return null
  }
}

export function stampSession(data: Record<string, unknown>): Record<string, unknown> {
  const session = process.env.CLAUDE_CODE_SESSION_ID
  return session ? { ...data, claude_session: session } : data
}

export function saveState(path: string, state: Record<string, unknown>, sets: readonly string[] = ['events']): void {
  mkdirSync(dirname(path), { recursive: true })
  const out: Record<string, unknown> = { ...state }
  for (const key of sets) out[key] = [...(state[key] as Iterable<unknown>)].sort()
  writeAtomic(path, JSON.stringify(stampSession(out)))
}

export type Held = { path: string; release: () => void }

const held = new Set<string>()
const startOf = (pid: number): string => ofProcess(pid, p => procStart(readStat(p))) ?? ''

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
    if (!text && Date.now() - st.mtimeMs < 2000) return null
    drop(path)
  }
  return null
}

function releaseLock(path: string): void {
  held.delete(path)
  try {
    if (lstatSync(path).isFile() && holder(readPlain(path))?.pid === process.pid) unlinkSync(path)
  } catch (err) {
    warnOnce(log, 'lock not released', err, { path })
  }
}

export function lockHeld(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    const h = holder(readPlain(path))
    return h !== null && alive(h)
  } catch (err) {
    warnOnce(log, 'lock unreadable', err, { path })
    return false
  }
}

export const MAX_AGE = 3600

export function shellWords(line: string): string[] | null {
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

export function runs(command: string, argv: readonly string[], ignore: readonly string[] = []): boolean {
  const words = shellWords(command)
  if (!words) return false
  const script = basename(argv[0] ?? '')
  const rest = without(argv.slice(1), ignore)
  return words.some((w, i) => {
    if (basename(w) !== script) return false
    const after = without(words.slice(i + 1), ignore).slice(0, rest.length)
    return after.length === rest.length && after.every((x, j) => x === rest[j])
  })
}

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

export function trayNote(title: string, message: string, log: Logger, more: NoteMore = {}): boolean {
  try {
    writeNote(title, message, { session: process.env.CLAUDE_CODE_SESSION_ID ?? '', pane: process.env.TMUX_PANE ?? '', pid: process.pid, tmux: process.env.TMUX ?? '' }, more)
  } catch (err) {
    log.warn('note failed', { title, ...errFields(err) })
    return false
  }
  log.info('note written', { title })
  return true
}

export const settings = (): Settings => load()
