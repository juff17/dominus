import { randomBytes } from 'node:crypto'
import { type Stats, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { type Logger, errCode, errorMessage } from './log.ts'

export type JsonRecord = Record<string, unknown>

export const isRecord = (v: unknown): v is JsonRecord => typeof v === 'object' && v !== null && !Array.isArray(v)

export const str = (v: unknown): string => (typeof v === 'string' ? v : '')
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
export const maybeStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
export const maybeNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
export const rec = (v: unknown): JsonRecord => (isRecord(v) ? v : {})
export const records = (v: unknown): JsonRecord[] => (Array.isArray(v) ? v.filter(isRecord) : [])

export const writeAtomic = (file: string, body: string | Uint8Array, mode?: number): void => void replaceFile(file, body, mode)

export function replaceFile(file: string, body: string | Uint8Array, mode = 0o600): Stats {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${randomBytes(8).toString('hex')}.tmp`
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode)
  try {
    writeFileSync(fd, body)
    const ours = fstatSync(fd)
    const there = lstatSync(tmp)
    if (there.ino !== ours.ino || there.dev !== ours.dev) throw new Error(`${tmp} was replaced before the rename`)
    renameSync(tmp, file)
    return ours
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  } finally {
    closeSync(fd)
  }
}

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

export type JsonRead = { found: true; value: unknown } | { found: false; missing: boolean; err: unknown }
export function readJson(file: string): JsonRead {
  try {
    return { found: true, value: JSON.parse(readPlain(file)) }
  } catch (err) {
    return { found: false, missing: errCode(err) === 'ENOENT', err }
  }
}

export function readJsonFile(file: string, log?: Pick<Logger, 'warn'>, message = 'file unreadable'): unknown {
  const r = readJson(file)
  if (r.found) return r.value
  if (!r.missing) log?.warn(message, { path: file, err: errorMessage(r.err) })
  return undefined
}

export function readTextFile(file: string, log?: Pick<Logger, 'warn'>, message = 'file unreadable'): string | undefined {
  try {
    return readPlain(file)
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log?.warn(message, { path: file, err: errorMessage(err) })
    return undefined
  }
}
