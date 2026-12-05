import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { type Logger, errCode, errorMessage } from './log.ts'

export type JsonRecord = Record<string, unknown>

export const isRecord = (v: unknown): v is JsonRecord => typeof v === 'object' && v !== null && !Array.isArray(v)

// Coercing fields of parsed JSON whose shape isn't checked whole: a field of
// the wrong type reads as empty.
export const str = (v: unknown): string => (typeof v === 'string' ? v : '')
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
// For an optional field, which stays undefined rather than reading as empty.
export const maybeStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
export const maybeNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
export const rec = (v: unknown): JsonRecord => (isRecord(v) ? v : {})
export const records = (v: unknown): JsonRecord[] => (Array.isArray(v) ? v.filter(isRecord) : [])

// Written whole, through a rename, so a reader never sees half a file. The
// hub's state folder is one sandboxed agents may write, so the temp file's
// name can't be guessed ahead, and it's made new (O_EXCL, O_NOFOLLOW): a
// symlink planted there fails the open rather than sending the body, and
// then the rename, somewhere else. Owner-only unless the caller says.
export function writeAtomic(file: string, body: string | Uint8Array, mode = 0o600): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(8).toString('hex')}.tmp`
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode)
  try {
    writeFileSync(fd, body)
    const ours = fstatSync(fd)
    // One that swapped the temp file between the open and the rename would
    // have its own file renamed into place: that's checked before.
    const there = lstatSync(tmp)
    if (there.ino !== ours.ino || there.dev !== ours.dev) throw new Error(`${tmp} was replaced before the rename`)
    renameSync(tmp, file)
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  } finally {
    closeSync(fd)
  }
}

// A file's text, only from a plain file. Many of the hub's files sit where a
// sandboxed agent can write (the state folder, the diagram cache), and a
// FIFO put there would hold a plain read until a writer came, and dominusd
// with it: O_NONBLOCK opens one at once, and it's refused as no file.
export function readPlainBytes(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile()) throw Object.assign(new Error(`${file} is not a plain file`), { code: 'EFTYPE' })
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}
export const readPlain = (file: string): string => readPlainBytes(file).toString('utf8')

// A JSON file read, telling a missing file from one that's there but can't
// be read or parsed, for a caller to whom the two mean different things.
export type JsonRead = { found: true; value: unknown } | { found: false; missing: boolean; err: unknown }
export function readJson(file: string): JsonRead {
  try {
    return { found: true, value: JSON.parse(readPlain(file)) }
  } catch (err) {
    return { found: false, missing: errCode(err) === 'ENOENT', err }
  }
}

// The parsed file, or undefined when it's missing (none yet), unreadable or
// broken. The last two are told to `log` as `message`, so each caller keeps
// its own fixed message.
export function readJsonFile(file: string, log?: Pick<Logger, 'warn'>, message = 'file unreadable'): unknown {
  const r = readJson(file)
  if (r.found) return r.value
  if (!r.missing) log?.warn(message, { path: file, err: errorMessage(r.err) })
  return undefined
}

// The file's text, or undefined when it's missing (none yet) or unreadable.
// Only an unreadable one is told to `log`, as `message`.
export function readTextFile(file: string, log?: Pick<Logger, 'warn'>, message = 'file unreadable'): string | undefined {
  try {
    return readPlain(file)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log?.warn(message, { path: file, err: errorMessage(err) })
    return undefined
  }
}
