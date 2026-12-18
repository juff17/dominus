import { closeSync, constants, fstatSync, mkdirSync, openSync, renameSync, statSync, writeSync } from 'node:fs'
import { file } from './contract.ts'

export const Level = { Debug: 'debug', Info: 'info', Warn: 'warn', Error: 'error' } as const
export type Level = (typeof Level)[keyof typeof Level]
export type Fields = Record<string, unknown>

const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const MAX_BYTES = 1024 * 1024
const CHECK_EVERY = 100

const isLevel = (name: string | undefined): name is Level => name !== undefined && Object.hasOwn(LEVELS, name)

export const logDir = (): string => file('logs')

function threshold(): number {
  const name = process.env.AGENT_HUB_LOG_LEVEL
  if (isLevel(name)) return LEVELS[name]
  return process.env.AGENT_HUB_DEBUG === '1' ? LEVELS.debug : LEVELS.info
}

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function fieldsOf(fields: Fields): Fields {
  const out: Fields = {}
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null) continue
    if (v instanceof Error) {
      out.err = v.message || v.name
      if (v.stack) out.stack = v.stack
    } else out[k] = typeof v === 'bigint' ? String(v) : v instanceof Set ? [...v] : v
  }
  return out
}

function json(fields: Fields): string {
  try {
    return JSON.stringify(fieldsOf(fields))
  } catch (e) {
    return JSON.stringify({ logError: `fields not serializable: ${errorMessage(e)}` })
  }
}

export function format(level: Level, component: string, message: string, fields: Fields = {}, now = new Date()): string {
  return `${now.toISOString()} ${level.toUpperCase()} ${component}: ${message} ${json(fields)}`
}

const writes = new Map<string, number>()

function append(path: string, text: string): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644)
  try {
    if (fstatSync(fd).isFile()) writeSync(fd, text)
  } finally {
    closeSync(fd)
  }
}

function writeIn(folder: string, component: string, line: string): void {
  mkdirSync(folder, { recursive: true })
  const path = `${folder}/${component}.log`
  const count = writes.get(component) ?? 0
  writes.set(component, count + 1)
  if (count % CHECK_EVERY === 0) {
    try {
      if (statSync(path).size > MAX_BYTES) renameSync(path, `${path}.1`)
    } catch {
    }
  }
  append(path, `${line}\n`)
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

function withSession(fields: Fields): Fields {
  const session = process.env.CLAUDE_CODE_SESSION_ID
  return session && fields.claude_session === undefined ? { ...fields, claude_session: session } : fields
}

export type Logger = {
  enabled(level: Level): boolean
  debug(message: string, fields?: Fields): void
  info(message: string, fields?: Fields): void
  warn(message: string, fields?: Fields): void
  error(message: string, fields?: Fields): void
}

export function logger(component: string): Logger {
  const at = (level: Level, message: string, fields: Fields = {}) => {
    if (LEVELS[level] < threshold()) return
    write(component, format(level, component, message, withSession(fields)))
  }
  return {
    enabled: level => LEVELS[level] >= threshold(),
    debug: (message, fields) => at(Level.Debug, message, fields),
    info: (message, fields) => at(Level.Info, message, fields),
    warn: (message, fields) => at(Level.Warn, message, fields),
    error: (message, fields) => at(Level.Error, message, fields),
  }
}
