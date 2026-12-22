import { isUtf8 } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'

import { dir, file } from '../../core/contract.ts'
import { readPlainBytes } from '../../core/json.ts'
import { errCode, errorMessage, logger, warnOnce } from '../../core/log.ts'
import { ProposeError } from './types.ts'

type Env = Record<string, string | undefined>

const PICTURES = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  [0xff, 0xd8, 0xff],
  [...Buffer.from('GIF87a')],
  [...Buffer.from('GIF89a')],
]
const MOST_MB = 20
const MB = 1024 * 1024
const MOST_SHOWN = 200_000

const log = logger('approvals')

class PictureError extends Error {}

export function realPath(p: string): string {
  try {
    return realpathSync(p)
  } catch (err) {
    warnOnce(log, 'picture path not resolved', err, { path: p })
    const parent = dirname(p)
    return parent === p ? p : join(realPath(parent), basename(p))
  }
}

export const runsDir = (env: Env): string => realPath(join(dir('state', env), 'runs'))
const pictureDirs = (env: Env): string[] => [runsDir(env), realPath(file('images', env))]

const startsWith = (data: Uint8Array, magic: readonly number[]): boolean => magic.every((b, i) => data[i] === b)

const isPicture = (data: Uint8Array): boolean =>
  PICTURES.some(m => startsWith(data, m)) || (startsWith(data, [...Buffer.from('RIFF')]) && startsWith(data.subarray(8), [...Buffer.from('WEBP')]))

const What = { Screenshot: 'screenshot', File: 'file' } as const
type What = (typeof What)[keyof typeof What]

export function attachment(path: string, env: Env, mostMb = MOST_MB, what: What = What.File): Buffer {
  const real = realPath(path)
  if (!pictureDirs(env).some(d => real === d || real.startsWith(d.endsWith(sep) ? d : `${d}${sep}`))) throw new PictureError(`Not in a test run’s folder, so not used: ${path}. Put it under ${runsDir(env)}`)
  const tooBig = `${what === What.File ? 'File' : 'Screenshot'} over ${mostMb} MB: ${path}`
  let data: Buffer
  try {
    const st = statSync(path)
    if (!st.isFile()) throw new PictureError(`No such ${what}: ${path}`)
    if (st.size > mostMb * MB) throw new PictureError(tooBig)
    data = readPlainBytes(path)
  } catch (e) {
    if (e instanceof PictureError) throw e
    if (errCode(e) === 'ENOENT' || errCode(e) === 'ENOTDIR') throw new PictureError(`No such ${what}: ${path}`)
    throw new PictureError(`${what === What.File ? 'File' : 'Screenshot'} not read: ${path} (${errorMessage(e)})`)
  }
  if (data.length > mostMb * MB) throw new PictureError(tooBig)
  return data
}

export function picture(path: string, env: Env, mostMb = MOST_MB): Buffer {
  const data = attachment(path, env, mostMb, What.Screenshot)
  if (!isPicture(data)) throw new PictureError(`Not a picture, so not used: ${path}`)
  return data
}

export const lastPart = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

export const typeOf = (data: Uint8Array): string => (startsWith(data, PICTURES[0]) ? 'image/png' : startsWith(data, PICTURES[1]) ? 'image/jpeg' : data[0] === 0x47 ? 'image/gif' : 'image/webp')

function copyOf(paths: unknown, n: number, env: Env): { bytes: Buffer; name: string } | null {
  const path = Array.isArray(paths) && Number.isInteger(n) && n >= 0 ? paths[n] : undefined
  if (typeof path !== 'string' || !isAbsolute(path)) return null
  const store = realPath(join(file('images', env), 'proposals'))
  const real = realPath(path)
  const parts = real.startsWith(`${store}${sep}`) ? real.slice(store.length + 1).split(sep) : []
  if (parts.length !== 3) return null
  try {
    return { bytes: readPlainBytes(real), name: lastPart(real) }
  } catch (e) {
    if (['ENOENT', 'ENOTDIR', 'EFTYPE'].includes(String(errCode(e)))) return null
    throw e
  }
}

export function shotOf(p: { images?: unknown }, n: number, env: Env = process.env): { bytes: Buffer; type: string; name: string } | null {
  const copy = copyOf(p.images, n, env)
  return copy && isPicture(copy.bytes) ? { ...copy, type: typeOf(copy.bytes) } : null
}

export function fileOf(p: { files?: unknown }, n: number, env: Env = process.env): { name: string; bytes: number; text: string | null; isCut: boolean } | null {
  const copy = copyOf(p.files, n, env)
  if (!copy) return null
  const { bytes, name } = copy
  const isText = isUtf8(bytes) && !bytes.includes(0)
  return { name, bytes: bytes.length, text: isText ? bytes.toString('utf8', 0, MOST_SHOWN) : null, isCut: isText && bytes.length > MOST_SHOWN }
}

function copyIn(env: Env, shots: readonly { real: string; data: Buffer }[]): string[] {
  const batch = join(file('images', env), 'proposals', `${Date.now()}-${randomBytes(4).toString('hex')}`)
  return shots.map(({ real, data }, i) => {
    const folder = join(batch, String(i))
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const path = join(folder, lastPart(real))
    writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
    return path
  })
}

const expand = (p: string, env: Env): string => (p === '~' ? env.HOME || homedir() : p.startsWith('~/') ? join(env.HOME || homedir(), p.slice(2)) : p)

export type Shots = { images: string[]; image_sources: string[] }

const Field = { Images: 'images', Files: 'files' } as const
type Field = (typeof Field)[keyof typeof Field]

function keep(given: unknown, env: Env, field: Field, read: (path: string) => Buffer): { copies: string[]; sources: string[] } {
  const what = field === Field.Files ? 'file' : 'screenshot'
  const invalid = (message: string): ProposeError => new ProposeError(422, 'invalid', message, field)
  if (given !== undefined && given !== null && !(Array.isArray(given) && given.every(i => typeof i === 'string'))) throw invalid(`${field} is a list of ${what} paths`)
  const found: { real: string; data: Buffer }[] = []
  for (const one of (given ?? []) as string[]) {
    const path = expand(one, env)
    if (!isAbsolute(path)) throw invalid(`A ${what} is named by its absolute path, not ${one}`)
    const real = realPath(resolve(path))
    try {
      found.push({ real, data: read(real) })
    } catch (e) {
      if (e instanceof PictureError) throw invalid(e.message)
      throw e
    }
  }
  return { copies: copyIn(env, found), sources: found.map(s => s.real) }
}

export function keepShots(images: unknown, env: Env, mostMb?: number): Shots {
  const { copies, sources } = keep(images, env, Field.Images, path => picture(path, env, mostMb))
  return { images: copies, image_sources: sources }
}

export function keepFiles(files: unknown, env: Env): { files: string[]; file_sources: string[] } {
  const { copies, sources } = keep(files, env, Field.Files, path => attachment(path, env))
  return { files: copies, file_sources: sources }
}

export function names(paths: readonly string[]): Map<string, string> {
  const out = new Map<string, string>()
  const seen = new Set<string>()
  for (const path of paths) {
    const base = lastPart(path)
    const suffix = extname(base)
    const stem = base.slice(0, base.length - suffix.length)
    let name = `${stem}${suffix}`
    for (let n = 2; seen.has(name); n++) name = `${stem}-${n}${suffix}`
    seen.add(name)
    out.set(path, name)
  }
  return out
}

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' }

export function multipart(name: string, data: Uint8Array): { body: Uint8Array; type: string } {
  const boundary = randomBytes(16).toString('hex')
  const kind = MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name.replace(/["\r\n]/g, '_')}"\r\nContent-Type: ${kind}\r\n\r\n`)
  const body = Buffer.concat([head, data, Buffer.from(`\r\n--${boundary}--\r\n`)])
  return { body: new Uint8Array(body), type: `multipart/form-data; boundary=${boundary}` }
}

export function placesOf(attached: ReadonlyMap<string, string>, images: readonly string[], sources: readonly string[]): Map<string, string> {
  const count = new Map<string, number>()
  for (const p of attached.keys()) count.set(lastPart(p), (count.get(lastPart(p)) ?? 0) + 1)
  const places = new Map(attached)
  for (const [i, path] of images.entries()) {
    const source = sources[i]
    if (source && !places.has(source)) places.set(source, attached.get(path) as string)
  }
  for (const [p, n] of attached) if (count.get(lastPart(p)) === 1) places.set(lastPart(p), n)
  return places
}
