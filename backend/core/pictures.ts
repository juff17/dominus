import { basename, dirname, extname, join, sep } from 'node:path'
import { realpathSync, statSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dir, file } from './contract.ts'
import { readPlainBytes } from './json.ts'
import { errCode, errorMessage, logger, warnOnce } from './log.ts'
import { isVideoName, videoType } from './video.ts'

const log = logger('approvals')

export type Env = Record<string, string | undefined>

const PICTURES = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  [0xff, 0xd8, 0xff],
  [...Buffer.from('GIF87a')],
  [...Buffer.from('GIF89a')],
]
const MOST_MB = 20
const MB = 1024 * 1024
export class PictureError extends Error {}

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

export const isPicture = (data: Uint8Array): boolean =>
  PICTURES.some(m => startsWith(data, m)) || (startsWith(data, [...Buffer.from('RIFF')]) && startsWith(data.subarray(8), [...Buffer.from('WEBP')]))
const What = { Screenshot: 'screenshot', Video: 'video', File: 'file' } as const
type What = (typeof What)[keyof typeof What]
const Opening = { screenshot: 'Screenshot', video: 'Video', file: 'File' } as const satisfies Record<What, string>

export function attachment(path: string, env: Env, mostMb = MOST_MB, what: What = What.File): Buffer {
  const real = realPath(path)
  if (!pictureDirs(env).some(d => real === d || real.startsWith(d.endsWith(sep) ? d : `${d}${sep}`))) throw new PictureError(`Not in a test run’s folder, so not used: ${path}. Put it under ${runsDir(env)}`)
  const tooBig = `${Opening[what]} over ${mostMb} MB: ${path}`
  let data: Buffer
  try {
    const st = statSync(path)
    if (!st.isFile()) throw new PictureError(`No such ${what}: ${path}`)
    if (st.size > mostMb * MB) throw new PictureError(tooBig)
    data = readPlainBytes(path)
  } catch (e) {
    if (e instanceof PictureError) throw e
    if (errCode(e) === 'ENOENT' || errCode(e) === 'ENOTDIR') throw new PictureError(`No such ${what}: ${path}`)
    throw new PictureError(`${Opening[what]} not read: ${path} (${errorMessage(e)})`)
  }
  if (data.length > mostMb * MB) throw new PictureError(tooBig)
  return data
}

export function picture(path: string, env: Env, mostMb = MOST_MB): Buffer {
  const data = attachment(path, env, mostMb, What.Screenshot)
  if (!isPicture(data)) throw new PictureError(`Not a picture, so not used: ${path}`)
  return data
}

export function shot(path: string, env: Env, mostMb = MOST_MB): Buffer {
  const isNamedVideo = isVideoName(path)
  const data = attachment(path, env, mostMb, isNamedVideo ? What.Video : What.Screenshot)
  if (isPicture(data)) {
    if (isNamedVideo) throw new PictureError(`A picture named as a video, so not used: ${path}`)
    return data
  }
  const type = videoType(data)
  if (!type) throw new PictureError(`Not a picture or an MP4 or WebM video, so not used: ${path}`)
  const suffix = type === 'video/mp4' ? '.mp4' : '.webm'
  if (extname(path).toLowerCase() !== suffix) throw new PictureError(`This video’s name must end in ${suffix}, or it won’t play where it’s posted: ${path}`)
  return data
}

export const lastPart = (p: string): string => p.slice(p.lastIndexOf('/') + 1)
export function typeOf(data: Uint8Array): string {
  const video = videoType(data)
  if (video) return video
  return startsWith(data, PICTURES[0]) ? 'image/png' : startsWith(data, PICTURES[1]) ? 'image/jpeg' : data[0] === 0x47 ? 'image/gif' : 'image/webp'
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

const MIME: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.mp4': 'video/mp4', '.webm': 'video/webm' }

export function multipart(name: string, data: Uint8Array): { body: Uint8Array; type: string } {
  const boundary = randomBytes(16).toString('hex')
  const kind = MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name.replace(/["\r\n]/g, '_')}"\r\nContent-Type: ${kind}\r\n\r\n`)
  const body = Buffer.concat([head, data, Buffer.from(`\r\n--${boundary}--\r\n`)])
  return { body: new Uint8Array(body), type: `multipart/form-data; boundary=${boundary}` }
}
