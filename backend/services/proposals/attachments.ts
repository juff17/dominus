import { ForgeKind, type Repo, api } from '../../core/forge.ts'
import { rec, str } from '../../core/json.ts'
import { type Caller, call, log, uploadFile, uploadGithubPicture } from './forge.ts'
import { join, sep } from 'node:path'

import { file } from '../../core/contract.ts'
import { type Shots, attachment, realPath, keepFiles, keepShots, lastPart, names, picture, placesOf } from './pictures.ts'
import { ProposeError, type ProposeCx, type RunCx, type Stored } from './types.ts'

const invalid = (message: string, field: string): ProposeError => new ProposeError(422, 'invalid', message, field)

const GITHUB_MOST_MB = 10

const IS_WEB = /^https?:\/\//
const REFS = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)|!\[([^\]]*)\]\(([^)]+)\)|\[([^[\]]*)\]\(([^)]+)\)/g
const targetOf = (inside: string): string => inside.trim().replace(/\s+("[^"]*"|'[^']*')$/, '').replace(/^<|>$/g, '')
const escaped = (name: string): string => name.replace(/[[\]\\]/g, '\\$&')

type Places = ReadonlyMap<string, string>
const placeOf = (places: Places, ref: string): string | undefined => places.get(ref) ?? places.get(lastPart(ref))

function deadPicture(body: string, places: Places, forge: string, isShownOnly: boolean): string {
  for (const [, , , inside] of body.matchAll(REFS)) {
    if (inside === undefined) continue
    const ref = targetOf(inside)
    if (IS_WEB.test(ref) || (forge === ForgeKind.Gitlab && ref.startsWith('/uploads/'))) continue
    if (isShownOnly) return `GitHub takes no pictures from you on this repo, so it can’t show ${ref}: take it out of the comment`
    if (!placeOf(places, ref)) return `${ref} isn’t one of the comment’s screenshots, or two share its name: name one by its file name or full path, or take it out`
  }
  return ''
}

type Sent = { url: string; isPicture: boolean }

function withUploads(body: string, places: Places, sent: ReadonlyMap<string, Sent>): string {
  const used = new Set<string>()
  const text = body.replace(REFS, (all: string, _code: string | undefined, alt: string | undefined, src: string | undefined, label: string | undefined, href: string | undefined) => {
    const ref = targetOf(src ?? href ?? '')
    if (!ref || IS_WEB.test(ref)) return all
    const name = src === undefined ? places.get(ref) : placeOf(places, ref)
    const file = name === undefined ? undefined : sent.get(name)
    if (name === undefined || !file) return all
    if (src !== undefined || !file.isPicture) used.add(name)
    return `${src !== undefined && file.isPicture ? '!' : ''}[${alt ?? label ?? ''}](${file.url})`
  })
  const rest = [...sent].filter(([name]) => !used.has(name)).map(([name, file]) => `${file.isPicture ? '!' : ''}[${escaped(name)}](${file.url})`)
  return [text, ...rest].join('\n\n')
}

const takesPictures = (host: string): boolean => host === 'github.com' || host.endsWith('.ghe.com')

async function mayUpload(cx: Caller, f: Repo): Promise<boolean> {
  if (!takesPictures(f.host)) return false
  return rec(rec(await api(call(cx), f, `repos/${f.project}`)).permissions).push !== false
}

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

export type Kept = Partial<Shots> & { files?: string[]; file_sources?: string[]; is_shown_only?: true }

export async function attach(cx: Pick<ProposeCx, 'exec' | 'env'>, f: Repo, body: string, req: { images?: unknown; files?: unknown }): Promise<Kept> {
  const isGithub = f.kind === ForgeKind.Github
  const files = texts(req.files)
  if (files.length && isGithub) throw invalid('GitHub’s API takes only pictures, so pass PNG, JPEG, GIF or WebP images, or quote the lines that matter in the body', 'files')
  const images = texts(req.images)
  const isShownOnly = isGithub && images.length > 0 && !(await mayUpload(cx, f))
  const given = [...images, ...files]
  const dead = deadPicture(body, placesOf(names(given), given, []), f.kind, isShownOnly)
  if (dead) throw invalid(dead, 'body')
  const shots = keepShots(req.images, cx.env, isGithub ? GITHUB_MOST_MB : undefined)
  const kept = keepFiles(req.files, cx.env)
  return { ...(shots.images.length ? shots : {}), ...(kept.files.length ? kept : {}), ...(isShownOnly ? { is_shown_only: true } : {}) }
}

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

export const hasFiles = (p: Stored): boolean => Array.isArray(p.files) && p.files.length > 0

export async function uploaded(p: Stored, cx: RunCx, f: Repo): Promise<string> {
  const body = str(p.body)
  const images = texts(p.images)
  const files = texts(p.files)
  const paths = [...images, ...files]
  const named = names(paths)
  const places = placesOf(named, paths, [...texts(p.image_sources), ...texts(p.file_sources)])
  const isShownOnly = p.is_shown_only === true
  const dead = deadPicture(body, places, f.kind, isShownOnly)
  if (dead) throw new Error(dead)
  if (!paths.length || isShownOnly) return body
  const all = [
    ...images.map(path => ({ path, data: picture(path, cx.env), isPicture: true })),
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
    sent.set(name, { url, isPicture })
    p.uploads = { ...rec(p.uploads), [name]: url }
    if (typeof had !== 'string') log.info('attachment uploaded', { id: p.id, path, bytes: data.length })
  }
  return withUploads(body, places, sent)
}
