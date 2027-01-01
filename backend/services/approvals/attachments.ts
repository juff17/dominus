import { ApiError, ForgeKind, type Repo, api } from '../../core/forge.ts'
import { rec, str } from '../../core/json.ts'
import { type Caller, PictureRefused, call, log, uploadFile, uploadGithubPicture } from './forge.ts'
import { join, sep } from 'node:path'

import { file } from '../../core/contract.ts'
import { type Shots, keepFiles, keepShots, placesOf } from './pictures.ts'
import { ProposeError, type ProposeCx, type RunCx, type Stored } from './types.ts'
import { attachment, lastPart, names, realPath, shot } from '../../core/pictures.ts'
import { shotsWord, videoType } from '../../core/video.ts'

const invalid = (message: string, field: string): ProposeError => new ProposeError(422, 'invalid', message, field)

const GITHUB_MOST_MB = 10

const IS_WEB = /^https?:\/\//
const REFS = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)|!\[([^\]]*)\]\(([^)]+)\)|\[([^[\]]*)\]\(([^)]+)\)/g
const targetOf = (inside: string): string => inside.trim().replace(/\s+("[^"]*"|'[^']*')$/, '').replace(/^<|>$/g, '')
const escaped = (name: string): string => name.replace(/[[\]\\]/g, '\\$&')

type Places = ReadonlyMap<string, string>
const placeOf = (places: Places, ref: string): string | undefined => places.get(ref) ?? places.get(lastPart(ref))

export const localPictures = (body: string, forge: string): string[] =>
  [...body.matchAll(REFS)].flatMap(([, , , inside]) => (inside === undefined ? [] : [targetOf(inside)])).filter(ref => !IS_WEB.test(ref) && !(forge === ForgeKind.Gitlab && ref.startsWith('/uploads/')))

function deadPicture(body: string, places: Places, forge: string, isShownOnly: boolean): string {
  for (const ref of localPictures(body, forge)) {
    if (isShownOnly) return `GitHub takes no pictures from you on this repo, so it can’t show ${ref}: take it out of the text`
    if (!placeOf(places, ref)) return `${ref} isn’t one of the screenshots or videos given, or two share its name: name one by its file name or full path, or take it out`
  }
  return ''
}

type Sent = { url: string; isPicture: boolean; isTagged: boolean }

const shownAs = ({ url, isTagged }: Sent, caption: string): string => (isTagged ? `${caption ? `${caption} ` : ''}<video src="${url}"></video>` : `![${caption}](${url})`)

function withoutPictures(body: string, places: Places): string {
  return body.replace(REFS, (all: string, _code: string | undefined, _alt: string | undefined, src: string | undefined, label: string | undefined, href: string | undefined) => {
    const ref = targetOf(src ?? href ?? '')
    if (!ref || IS_WEB.test(ref)) return all
    if (src !== undefined) return placeOf(places, ref) ? '' : all
    return places.has(ref) ? (label ?? '') : all
  })
}

function withUploads(body: string, places: Places, sent: ReadonlyMap<string, Sent>, heading: string): string {
  const used = new Set<string>()
  const text = body.replace(REFS, (all: string, _code: string | undefined, alt: string | undefined, src: string | undefined, label: string | undefined, href: string | undefined) => {
    const ref = targetOf(src ?? href ?? '')
    if (!ref || IS_WEB.test(ref)) return all
    const name = src === undefined ? places.get(ref) : placeOf(places, ref)
    const file = name === undefined ? undefined : sent.get(name)
    if (name === undefined || !file) return all
    if (src !== undefined || !file.isPicture) used.add(name)
    return src !== undefined && file.isPicture ? shownAs(file, alt ?? '') : `[${alt ?? label ?? ''}](${file.url})`
  })
  const rest = [...sent].filter(([name]) => !used.has(name)).map(([name, file]) => (file.isPicture ? shownAs(file, file.isTagged ? '' : escaped(name)) : `[${escaped(name)}](${file.url})`))
  return [text, ...(heading && rest.length ? [heading] : []), ...rest].filter(Boolean).join('\n\n')
}

const takesPictures = (host: string): boolean => host === 'github.com' || host.endsWith('.ghe.com')

async function mayUpload(cx: Caller, f: Repo): Promise<boolean> {
  if (!takesPictures(f.host)) return false
  return rec(rec(await api(call(cx), f, `repos/${f.project}`)).permissions).push !== false
}

export const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

export type Kept = Partial<Shots> & { files?: string[]; file_sources?: string[]; is_shown_only?: true }

export async function attach(cx: Pick<ProposeCx, 'exec' | 'env'>, f: Repo, body: string, req: { images?: unknown; files?: unknown }): Promise<Kept> {
  const isGithub = f.kind === ForgeKind.Github
  const files = texts(req.files)
  if (files.length && isGithub) throw invalid('GitHub’s API takes only pictures and videos, so pass PNG, JPEG, GIF or WebP images or MP4 or WebM videos as images, or quote the lines that matter in the body', 'files')
  const images = texts(req.images)
  const isShownOnly = isGithub && images.length > 0 && !(await mayUpload(cx, f))
  const given = [...images, ...files]
  const dead = deadPicture(body, placesOf(names(given), given, []), f.kind, isShownOnly)
  if (dead) throw invalid(dead, 'body')
  const shots = keepShots(req.images, cx.env, isGithub ? GITHUB_MOST_MB : undefined)
  const kept = keepFiles(req.files, cx.env)
  return { ...(shots.images.length ? shots : {}), ...(kept.files.length ? kept : {}), ...(isShownOnly ? { is_shown_only: true } : {}) }
}

const MAY_SKIP: ReadonlySet<string> = new Set(['open', 'push'])
export const needsYouToPost = (p: Stored): boolean => p.kind === 'push'
export const maySkipImages = (p: Stored): boolean => MAY_SKIP.has(p.kind)

const TAKES_PASTE = new Set(['comment', 'reply', 'general'])

export function pasteRefused(p: Stored): string {
  if (!TAKES_PASTE.has(p.kind)) return 'Only a PR comment or reply takes pasted pictures'
  if (p.is_shown_only === true) return 'GitHub takes no pictures from you on this repo, so take the pasted ones out'
  return ''
}

export function pasteInto(p: Stored, paths: readonly string[], env: Record<string, string | undefined>): void {
  const pasted = realPath(join(file('images', env), 'comment'))
  const had = new Set(texts(p.image_sources))
  const fresh = paths.filter(path => !had.has(realPath(path)))
  const stray = fresh.find(path => !realPath(path).startsWith(`${pasted}${sep}`))
  if (stray) throw new Error(`${stray} wasn’t pasted into a comment, so it isn’t sent`)
  if (!fresh.length) return
  const kept = keepShots(fresh, env, p.pr.forge === ForgeKind.Github ? GITHUB_MOST_MB : undefined)
  p.images = [...texts(p.images), ...kept.images]
  p.image_sources = [...texts(p.image_sources), ...kept.image_sources]
  log.info('pasted pictures added', { id: p.id, n: kept.images.length })
}

export function takeOutPasted(p: Stored, paths: readonly string[], env: Record<string, string | undefined>): void {
  const pasted = `${realPath(join(file('images', env), 'comment'))}${sep}`
  const out = new Set(paths.map(realPath).filter(path => path.startsWith(pasted)))
  const sources = texts(p.image_sources)
  const isKept = (_: string, i: number) => !out.has(sources[i])
  if (sources.every(isKept)) return
  p.images = texts(p.images).filter(isKept)
  p.image_sources = sources.filter(isKept)
  delete p.uploads
  log.info('pasted pictures taken out', { id: p.id, n: out.size })
}

export const hasFiles = (p: Stored): boolean => Array.isArray(p.files) && p.files.length > 0

function attachedTo(p: Stored) {
  const images = texts(p.images)
  const files = texts(p.files)
  const paths = [...images, ...files]
  const named = names(paths)
  return { images, files, paths, named, places: placesOf(named, paths, [...texts(p.image_sources), ...texts(p.file_sources)]) }
}

export async function uploaded(p: Stored, cx: RunCx, f: Repo, body = str(p.body), heading = ''): Promise<string> {
  const { images, files, paths, named, places } = attachedTo(p)
  const isShownOnly = p.is_shown_only === true
  const dead = deadPicture(body, places, f.kind, isShownOnly)
  if (dead) throw new Error(dead)
  if (!paths.length || isShownOnly) return body
  const all = [
    ...images.map(path => ({ path, data: shot(path, cx.env), isPicture: true })),
    ...files.map(path => ({ path, data: attachment(path, cx.env), isPicture: false })),
  ]
  const before = rec(p.uploads)
  const isNew = all.some(({ path }) => typeof before[named.get(path) as string] !== 'string')
  const repoId = f.kind === ForgeKind.Github && isNew ? rec(await api(call(cx), f, `repos/${f.project}`)).id : null
  const sent = new Map<string, Sent>()
  for (const { path, data, isPicture } of all) {
    const name = named.get(path) as string
    const had = before[name]
    const url = typeof had === 'string' ? had : f.kind === ForgeKind.Github ? await uploadGithubPicture(cx, f, repoId, name, data) : await uploadFile(cx, f, name, data)
    sent.set(name, { url, isPicture, isTagged: f.kind === ForgeKind.Github && videoType(data) !== null })
    p.uploads = { ...rec(p.uploads), [name]: url }
    if (typeof had !== 'string') log.info('attachment uploaded', { id: p.id, path, bytes: data.length })
  }
  return withUploads(body, places, sent, heading)
}

export type Illustrated = { body: string; hasPictures: boolean; refused: string }

export async function illustrated(p: Stored, cx: RunCx, f: Repo, body: string, heading = ''): Promise<Illustrated> {
  const { images, places } = attachedTo(p)
  const what = shotsWord(images)
  if (p.skip_images === true) {
    const text = withoutPictures(body, places)
    const dead = deadPicture(text, new Map(), f.kind, false)
    if (dead) throw new Error(dead)
    return { body: text, hasPictures: false, refused: '' }
  }
  try {
    return { body: await uploaded(p, cx, f, body, heading), hasPictures: images.length > 0 && p.is_shown_only !== true, refused: '' }
  } catch (err) {
    if (err instanceof ApiError) throw new Error(`The ${what.toLowerCase()} weren’t uploaded, so nothing was pushed (${err.message}). Try again, or untick posting them to go without`)
    if (!(err instanceof PictureRefused)) throw err
    log.warn('screenshots refused, so only the text goes out', { id: p.id, kind: p.kind, err })
    return { body: withoutPictures(body, places), hasPictures: false, refused: ` without its ${what.toLowerCase()}: ${err.said}` }
  }
}
