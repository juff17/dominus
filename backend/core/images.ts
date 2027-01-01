import { copyFileSync, lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'

import { file } from './contract.ts'
import { isRecord } from './json.ts'
import { images as imagesPrompt } from './prompts/shared.ts'
import { errCode, errorMessage, logger } from './log.ts'
import { t } from './text.ts'

const log = logger('images')

export type Image = { n: number; path: string }
export const Kind = { Agent: 'agent', Todo: 'todo', Ticket: 'ticket', Comment: 'comment' } as const
export type Kind = (typeof Kind)[keyof typeof Kind]

export const imagesDir = (kind: Kind): string => join(file('images'), kind)

const PLACEHOLDERS = /\[Image #\d+\]/g
const placeholder = (n: number): string => `[Image #${n}]`

export const withoutImages = (text: string): string => text.replace(PLACEHOLDERS, ' ').replace(/\s+/g, ' ').trim()

export function renumber(text: string, images: readonly Image[]): { text: string; images: Image[] } {
  const sorted = [...images].sort((x, y) => x.n - y.n)
  const to = new Map(sorted.map((i, k) => [i.n, k + 1]))
  return {
    text: text.replace(/\[Image #(\d+)\]/g, (all, n: string) => (to.has(Number(n)) ? placeholder(to.get(Number(n)) ?? 0) : all)),
    images: sorted.map((i, k) => ({ n: k + 1, path: i.path })),
  }
}

export const imageList = (v: unknown): Image[] =>
  Array.isArray(v)
    ? v.flatMap((i): Image[] => (isRecord(i) && Number.isSafeInteger(i.n) && (i.n as number) >= 1 && typeof i.path === 'string' && i.path !== '' ? [{ n: i.n as number, path: i.path }] : []))
    : []

export function imagesLine(images: readonly Image[]): string {
  if (!images.length) return ''
  return imagesPrompt(images.map(i => `${placeholder(i.n)} is ${i.path}`).join(', '))
}

const [ATTACHED, READ_THEM] = imagesPrompt('\n').split('\n')

export function withoutImagesLine(text: string): { text: string; images: number } {
  const from = text.lastIndexOf(ATTACHED)
  if (from < 0 || !text.trimEnd().endsWith(READ_THEM)) return { text, images: 0 }
  return { text: text.slice(0, from).trimEnd(), images: text.slice(from).match(PLACEHOLDERS)?.length ?? 0 }
}

export function imagePaths(text: string): string[] {
  if (!withoutImagesLine(text).images) return []
  const named = text.slice(text.lastIndexOf(ATTACHED) + ATTACHED.length).trimEnd().slice(0, -READ_THEM.length)
  return named.split(/(?:^|, )\[Image #\d+\] is /).slice(1)
}

const pad = (n: number): string => String(n).padStart(2, '0')
function fileName(ext: string, now: number): string {
  const d = new Date(now)
  const day = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  const time = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  return `image-${day}-${time}-${Math.random().toString(36).slice(2, 8)}.${ext}`
}

export function saveImage(data: Buffer, ext: string, dir: string, now = Date.now()): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, fileName(ext, now))
  writeFileSync(path, data, { flag: 'wx' })
  return path
}

function copyImage(from: string, dir: string, now = Date.now()): string {
  mkdirSync(dir, { recursive: true })
  const ext = extname(from).slice(1).toLowerCase() || 'img'
  const path = join(dir, fileName(ext, now))
  copyFileSync(from, path)
  return path
}

export type Pasted = { image: string } | { error: string }
export function attachFiles(files: readonly string[], dir: string): Pasted[] {
  return files.map(from => {
    try {
      const image = copyImage(from, dir)
      log.info('image attached', { path: image, from })
      return { image }
    } catch (err) {
      log.error('image not copied', { path: from, err })
      return { error: t('images.notSaved', { err: errorMessage(err) }) }
    }
  })
}

const IMAGE_NAME = /^image-\d{8}-\d{6}-[a-z0-9]+\.[a-z0-9]+$/

export function sweepImages(dir: string, keep: ReadonlySet<string>, ms: number, now = Date.now()): number {
  let names: string[]
  try {
    if (lstatSync(dir).isSymbolicLink()) {
      log.warn('images folder refused', { path: dir, err: 'a link' })
      return 0
    }
    names = readdirSync(dir).filter(n => IMAGE_NAME.test(n))
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('images folder unreadable', { path: dir, err })
    return 0
  }
  let removed = 0
  for (const name of names) {
    const path = join(dir, name)
    if (keep.has(path)) continue
    try {
      const st = lstatSync(path)
      if (!st.isFile() || now - st.mtimeMs < ms) continue
      unlinkSync(path)
      removed++
    } catch (err) {
      log.warn('image not removed', { path, err })
    }
  }
  if (removed) log.info('old images removed', { path: dir, n: removed })
  return removed
}
