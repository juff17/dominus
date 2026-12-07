// Images pasted into a prompt, the way Claude Code takes them: the prompt
// shows each as [Image #n]. Each is saved as a file, and the agent is given
// its path to read with its Read tool: claude's command line has no way to
// attach one.

import { copyFileSync, lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'

import { file } from './contract.ts'
import { isRecord } from './json.ts'
import { images as imagesPrompt } from './prompts/shared.ts'
import { errCode, errorMessage, logger } from './log.ts'
import { t } from './text.ts'

const log = logger('images')

// `n` is the number its placeholder shows.
export type Image = { n: number; path: string }
export type Kind = 'agent' | 'todo'

// AGENT_HUB_IMAGES is for tests. Beside the todo list's store.
export const imagesDir = (kind: Kind): string => join(file('images'), kind)

export const PLACEHOLDERS = /\[Image #\d+\]/g
const placeholder = (n: number): string => `[Image #${n}]`

// Text with its placeholders taken out, for a name made from it.
export const withoutImages = (text: string): string => text.replace(PLACEHOLDERS, ' ').replace(/\s+/g, ' ').trim()

// Numbers the images 1, 2… in order, and their placeholders in `text` with
// them: for a list given as paths alone (dominus-todo file --image).
export function renumber(text: string, images: readonly Image[]): { text: string; images: Image[] } {
  const sorted = [...images].sort((x, y) => x.n - y.n)
  const to = new Map(sorted.map((i, k) => [i.n, k + 1]))
  return {
    text: text.replace(/\[Image #(\d+)\]/g, (all, n: string) => (to.has(Number(n)) ? placeholder(to.get(Number(n)) ?? 0) : all)),
    images: sorted.map((i, k) => ({ n: k + 1, path: i.path })),
  }
}

// A spec, a store entry or a request's list keeps only well-formed images,
// each as its number and path alone.
export const imageList = (v: unknown): Image[] =>
  Array.isArray(v)
    ? v.flatMap((i): Image[] => (isRecord(i) && Number.isSafeInteger(i.n) && (i.n as number) >= 1 && typeof i.path === 'string' && i.path !== '' ? [{ n: i.n as number, path: i.path }] : []))
    : []

// What the agent is told about them (prompts/shared.ts).
export function imagesLine(images: readonly Image[]): string {
  if (!images.length) return ''
  return imagesPrompt(images.map(i => `${placeholder(i.n)} is ${i.path}`).join(', '))
}

// ------------------------------------------------------------ files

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
  writeFileSync(path, data)
  return path
}

// A file pasted by its path is copied in too, so a screenshot in /tmp is
// still there when the agent starts.
export function copyImage(from: string, dir: string, now = Date.now()): string {
  mkdirSync(dir, { recursive: true })
  const ext = extname(from).slice(1).toLowerCase() || 'img'
  const path = join(dir, fileName(ext, now))
  copyFileSync(from, path)
  return path
}

// Pasted paths, each copied into `dir` or the reason it couldn't be.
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

// The names fileName() gives: only those are ever swept.
const IMAGE_NAME = /^image-\d{8}-\d{6}-[a-z0-9]+\.[a-z0-9]+$/

// Removes the images in `dir` older than `ms` that nothing in `keep` names:
// prompts closed without saving, and todos long gone. Only files this made,
// in a real folder: a folder made a link to your home would otherwise lose
// every old file in it.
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
