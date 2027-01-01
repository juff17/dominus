import { isUtf8 } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'

import { file } from '../../core/contract.ts'
import { readPlainBytes } from '../../core/json.ts'
import { errCode } from '../../core/log.ts'
import { videoType } from '../../core/video.ts'
import { ProposeError } from './types.ts'
import { type Env, PictureError, attachment, isPicture, lastPart, realPath, shot, typeOf } from '../../core/pictures.ts'

const MOST_SHOWN = 200_000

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
  return copy && (isPicture(copy.bytes) || videoType(copy.bytes)) ? { ...copy, type: typeOf(copy.bytes) } : null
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
  const { copies, sources } = keep(images, env, Field.Images, path => shot(path, env, mostMb))
  return { images: copies, image_sources: sources }
}

export function keepFiles(files: unknown, env: Env): { files: string[]; file_sources: string[] } {
  const { copies, sources } = keep(files, env, Field.Files, path => attachment(path, env))
  return { files: copies, file_sources: sources }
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
