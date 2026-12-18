import { closeSync, constants, fstatSync, mkdirSync, openSync, renameSync, statSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { file } from './contract.ts'

export const Level = { Debug: 'debug', Info: 'info', Warn: 'warn', Error: 'error' } as const
export type Level = (typeof Level)[keyof typeof Level]
export type Fields = Record<string, unknown>

export const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
export const MAX_BYTES = 1024 * 1024
const CHECK_EVERY = 100

const isLevel = (name: string | undefined): name is Level => name !== undefined && Object.hasOwn(LEVELS, name)

export const logDir = (): string => file('logs')
export function threshold(): number {
  const name = process.env.AGENT_HUB_LOG_LEVEL
  if (isLevel(name)) return LEVELS[name]
  return process.env.AGENT_HUB_DEBUG === '1' ? LEVELS.debug : LEVELS.info
}

function fieldsOf(fields: Fields | undefined): Fields {
  const out: Fields = {}
  for (const [k, v] of Object.entries(fields ?? {})) {
    if (v === undefined) continue
    if (v instanceof Error) {
      out.err = v.message
      if (v.stack) out.stack = v.stack
    } else out[k] = typeof v === 'bigint' ? String(v) : v
  }
  return out
}

function json(fields: Fields | undefined): string {
  try {
    return JSON.stringify(fieldsOf(fields))
  } catch (e) {
    return JSON.stringify({ logError: `fields not serializable: ${errorMessage(e)}` })
  }
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e))
export const errCode = (e: unknown): unknown => (typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined)

export function format(level: Level, component: string, message: string, fields: Fields = {}, now = new Date()): string {
  return `${now.toISOString()} ${level.toUpperCase()} ${component}: ${message} ${json(fields)}`
}

type Writer = { dir: string; count: number }
const writers = new Map<string, Writer>()

function writer(component: string): Writer {
  let w = writers.get(component)
  if (!w) {
    w = { dir: '', count: 0 }
    writers.set(component, w)
  }
  return w
}

function append(file: string, text: string): void {
  const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644)
  try {
    if (!fstatSync(fd).isFile()) return
    writeSync(fd, text)
  } finally {
    closeSync(fd)
  }
}

function write(component: string, line: string): void {
  try {
    writeIn(logDir(), component, line)
  } catch {
    const alt = process.env.AGENT_HUB_SANDBOX_LOG_DIR
    try {
      if (alt) writeIn(alt, component, line)
    } catch {
    }
  }
}

function writeIn(dir: string, component: string, line: string): void {
  const w = writer(component)
  const file = join(dir, `${component}.log`)
  if (w.dir !== dir) {
    mkdirSync(dir, { recursive: true })
    w.dir = dir
    w.count = 0
  }
  if (w.count++ % CHECK_EVERY === 0) {
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`)
    } catch {
    }
  }
  try {
    append(file, `${line}\n`)
  } catch (e) {
    if (errCode(e) !== 'ENOENT') throw e
    mkdirSync(dir, { recursive: true })
    append(file, `${line}\n`)
  }
}

export type Logger = {
  component: string
  enabled(level: Level): boolean
  debug(message: string, fields?: Fields): void
  info(message: string, fields?: Fields): void
  warn(message: string, fields?: Fields): void
  error(message: string, fields?: Fields): void
  child(fields: Fields): Logger
  span<T>(name: string, fields: Fields, fn: () => T, opts?: { level?: Level; failLevel?: Level }): T
}

export function withSession(fields: Fields): Fields {
  const session = process.env.CLAUDE_CODE_SESSION_ID
  return session && fields.claude_session === undefined ? { ...fields, claude_session: session } : fields
}

export function logger(component: string, base: Fields = {}): Logger {
  const at = (level: Level, message: string, fields?: Fields) => {
    if (LEVELS[level] < threshold()) return
    write(component, format(level, component, message, withSession({ ...base, ...fields })))
  }
  return {
    component,
    enabled: level => LEVELS[level] >= threshold(),
    debug: (message, fields) => at(Level.Debug, message, fields),
    info: (message, fields) => at(Level.Info, message, fields),
    warn: (message, fields) => at(Level.Warn, message, fields),
    error: (message, fields) => at(Level.Error, message, fields),
    child: fields => logger(component, { ...base, ...fields }),
    span(name, fields, fn, { level = 'info', failLevel = 'error' } = {}) {
      const started = performance.now()
      const ms = () => Math.round(performance.now() - started)
      at(Level.Debug, `${name} start`, fields)
      const done = () => at(level, `${name} done`, { ...fields, ms: ms() })
      const failed = (e: unknown): never => {
        at(failLevel, `${name} failed`, { ...fields, ms: ms(), err: errorMessage(e), stack: e instanceof Error ? e.stack : undefined })
        throw e
      }
      let out: ReturnType<typeof fn>
      try {
        out = fn()
      } catch (e) {
        return failed(e)
      }
      if (out instanceof Promise) {
        return out.then(v => {
          done()
          return v
        }, failed) as typeof out
      }
      done()
      return out
    },
  }
}

const warned = new Set<string>()
const messageOf = (err: unknown): string =>
  String((typeof err === 'object' && err !== null && 'message' in err ? err.message : undefined) ?? err)

export function warnOnce(log: Logger, message: string, err: unknown, fields: Fields = {}): void {
  const failure = { ...fields, err: messageOf(err) }
  if (errCode(err) === 'ENOENT') {
    log.debug(message, failure)
    return
  }
  const key = `${message}\0${fields.path ?? ''}\0${fields.cmd ?? ''}\0${fields.id ?? ''}\0${failure.err}`
  if (warned.has(key)) {
    log.debug(message, failure)
    return
  }
  if (warned.size > 1000) warned.clear()
  warned.add(key)
  log.warn(message, failure)
}

export const onceLogger = (log: Logger): Pick<Logger, 'warn'> => ({ warn: (message, fields = {}) => warnOnce(log, message, fields.err, fields) })
