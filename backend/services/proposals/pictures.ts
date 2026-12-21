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
const MAX_PICTURE = 20 * 1024 * 1024

const log = logger('approvals')

class PictureError extends Error {}

function realPath(p: string): string {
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

export function picture(path: string, env: Env): Buffer {
  const real = realPath(path)
  if (!pictureDirs(env).some(d => real === d || real.startsWith(d.endsWith(sep) ? d : `${d}${sep}`))) throw new PictureError(`Not in a test run’s folder, so not used: ${path}. Put it under ${runsDir(env)}`)
  let data: Buffer
  try {
    const st = statSync(path)
    if (!st.isFile()) throw new PictureError(`No such screenshot: ${path}`)
    if (st.size > MAX_PICTURE) throw new PictureError(`Screenshot over 20 MB: ${path}`)
    data = readPlainBytes(path)
  } catch (e) {
    if (e instanceof PictureError) throw e
    if (errCode(e) === 'ENOENT' || errCode(e) === 'ENOTDIR') throw new PictureError(`No such screenshot: ${path}`)
    throw new PictureError(`Screenshot not read: ${path} (${errorMessage(e)})`)
  }
  if (data.length > MAX_PICTURE) throw new PictureError(`Screenshot over 20 MB: ${path}`)
  if (!isPicture(data)) throw new PictureError(`Not a picture, so not used: ${path}`)
  return data
}

export const lastPart = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

export const typeOf = (data: Uint8Array): string => (startsWith(data, PICTURES[0]) ? 'image/png' : startsWith(data, PICTURES[1]) ? 'image/jpeg' : data[0] === 0x47 ? 'image/gif' : 'image/webp')

export function shotOf(p: { images?: unknown }, n: number, env: Env = process.env): { bytes: Buffer; type: string; name: string } | null {
  const images = Array.isArray(p.images) ? p.images : []
  const path = Number.isInteger(n) && n >= 0 ? images[n] : undefined
  if (typeof path !== 'string' || !isAbsolute(path)) return null
  const store = realPath(join(file('images', env), 'proposals'))
  const real = realPath(path)
  const parts = real.startsWith(`${store}${sep}`) ? real.slice(store.length + 1).split(sep) : []
  if (parts.length !== 3) return null
  let data: Buffer
  try {
    data = readPlainBytes(real)
  } catch (e) {
    if (['ENOENT', 'ENOTDIR', 'EFTYPE'].includes(String(errCode(e)))) return null
    throw e
  }
  if (!isPicture(data)) return null
  return { bytes: data, type: typeOf(data), name: lastPart(real) }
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

const invalid = (message: string): ProposeError => new ProposeError(422, 'invalid', message, 'images')

export function keepShots(images: unknown, env: Env): Shots {
  if (images !== undefined && images !== null && !(Array.isArray(images) && images.every(i => typeof i === 'string'))) throw invalid('images is a list of screenshot paths')
  const shots: { real: string; data: Buffer }[] = []
  for (const given of (images ?? []) as string[]) {
    const path = expand(given, env)
    if (!isAbsolute(path)) throw invalid(`A screenshot is named by its absolute path, not ${given}`)
    const real = realPath(resolve(path))
    try {
      shots.push({ real, data: picture(real, env) })
    } catch (e) {
      if (e instanceof PictureError) throw invalid(e.message)
      throw e
    }
  }
  return { images: copyIn(env, shots), image_sources: shots.map(s => s.real) }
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
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${kind}\r\n\r\n`)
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
