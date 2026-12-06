// The jira kind, test's and ticket-work's: a comment for a Jira ticket, in
// Markdown with its screenshots, which dominusd itself posts once the user
// approves it, so the words posted are exactly the words approved.
//
// The login is the one Tickets reads (settings/env.ts): the .env at the
// install root, or $DOMINUS_ENV_FILE, with any JIRA_* in the environment
// over it. The token goes in a header and nowhere else: it is never logged,
// thrown or returned. A scoped token works only through the api.atlassian.com
// gateway, found from the site's tenant_info each time; a classic one
// (JIRA_TOKEN_KIND=classic) works on the site itself.
//
// Jira's REST v2 takes wiki markup, so the common Markdown forms are turned
// into it here. Screenshots are uploaded as attachments first, then shown
// where the comment names them.

import { randomBytes } from 'node:crypto'
import { mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'

import { dir, file } from '../../core/contract.ts'
import { isRecord, readPlain, readPlainBytes, rec } from '../../core/json.ts'
import { errCode, errorMessage } from '../../core/log.ts'
import { envFile, readEnv } from '../../settings/env.ts'
import { browseUrl, trimSite } from '../tickets/jira.ts'
import { log, pyStr, splitLines } from './forge.ts'
import type { Clock, Fetch, Kind, ProposeCx, Ran, RunCx, Stored, Who } from './types.ts'
import { ProposeError } from './types.ts'

type Env = Record<string, string | undefined>

const TIMEOUT_S = 30
// A Jira ticket's key: ENG-412.
export const KEY = /^[A-Z][A-Z0-9_]*-\d+$/
// Only real pictures go up: a proposal's file is the agent's to write, so a
// path in it could name any file of yours.
const PICTURES = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  [0xff, 0xd8, 0xff],
  [...Buffer.from('GIF87a')],
  [...Buffer.from('GIF89a')],
]
export const MAX_PICTURE = 20 * 1024 * 1024
const SCOPES = 'write:comment:jira and write:attachment:jira'

// A call that failed: the message is safe to show and log.
export class JiraError extends Error {}

// Jira refused the token, or there is none.
export class JiraAuthError extends JiraError {}

// ------------------------------------------------------------ credentials

// Holds the token: never logged, never spread into a log's fields.
export type JiraLogin = { site: string; email: string; token: string; isClassic: boolean }

// The login, as Tickets reads it: .env, with any JIRA_* set in the
// environment over it.
export function config(env: Env): JiraLogin {
  const path = env.DOMINUS_ENV_FILE || envFile()
  let unread = ''
  const values = readEnv({
    file: path,
    environ: env,
    read: f => {
      try {
        return readPlain(f)
      } catch (e) {
        unread = String(errCode(e) ?? errorMessage(e))
        return undefined
      }
    },
  })
  if (unread && !values.JIRA_API_TOKEN) throw new JiraAuthError(`No Jira login: ${path} can't be read (${unread})`)
  let site = trimSite(values.JIRA_SITE ?? '')
  if (site && !site.startsWith('https://')) site = `https://${site.replace(/^http:\/\//, '')}`
  const gone = (
    [
      ['JIRA_SITE', site],
      ['JIRA_EMAIL', values.JIRA_EMAIL],
      ['JIRA_API_TOKEN', values.JIRA_API_TOKEN],
    ] as const
  )
    .filter(([, v]) => !v)
    .map(([k]) => k)
  if (gone.length) throw new JiraAuthError(`No Jira login: ${gone.join(', ')} not set in ${path}`)
  return { site, email: values.JIRA_EMAIL as string, token: values.JIRA_API_TOKEN as string, isClassic: values.JIRA_TOKEN_KIND === 'classic' }
}

// ------------------------------------------------------------ calls

const basic = (c: JiraLogin): string => `Basic ${Buffer.from(`${c.email}:${c.token}`).toString('base64')}`

type CallCx = { fetch: Fetch; clock?: Clock }
type CallOpts = { method?: string; body?: Uint8Array | string; headers?: Record<string, string>; isAuthed?: boolean }

// Why a fetch got no answer, without anything of the request in it.
function whyNoAnswer(e: unknown): string {
  if (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError')) return 'timed out'
  const cause = e instanceof Error ? (e as Error & { cause?: unknown }).cause : undefined
  return errorMessage(cause ?? e)
}

// A redirect is a failure (redirect: 'manual'): following it would send the
// token on to wherever it points (an SSO host, plain http), and turn a POST
// into a GET that posts nothing yet reads as done.
async function call(cx: CallCx, c: JiraLogin, url: string, { method = 'GET', body, headers = {}, isAuthed = true }: CallOpts = {}): Promise<unknown> {
  const path = new URL(url).pathname
  const all: Record<string, string> = { Accept: 'application/json', ...headers }
  if (isAuthed) all.Authorization = basic(c)
  const seconds = Math.max(1, Math.min(TIMEOUT_S, cx.clock ? cx.clock.left() : TIMEOUT_S))
  let r: Awaited<ReturnType<Fetch>>
  try {
    r = await cx.fetch(url, { method, headers: all, ...(body !== undefined ? { body } : {}), redirect: 'manual', signal: AbortSignal.timeout(seconds * 1000) })
  } catch (e) {
    throw new JiraError(`Jira didn't answer on ${path}: ${whyNoAnswer(e)}`)
  }
  if (r.status === 401 || r.status === 403) throw new JiraAuthError(`Jira refused the hub's token (HTTP ${r.status} on ${path}): it needs ${SCOPES}, as README.md's Jira part says`)
  if (!r.ok) throw new JiraError(`HTTP ${r.status} on ${path}`)
  let text: string
  try {
    text = await r.text()
  } catch (e) {
    throw new JiraError(`Jira didn't answer on ${path}: ${whyNoAnswer(e)}`)
  }
  try {
    return text ? JSON.parse(text) : null
  } catch {
    throw new JiraError(`Not JSON from ${path}`)
  }
}

export async function base(cx: CallCx, c: JiraLogin): Promise<string> {
  if (c.isClassic) return c.site
  const info = await call(cx, c, `${c.site}/_edge/tenant_info`, { isAuthed: false })
  const cloud = isRecord(info) ? info.cloudId : undefined
  if (!cloud || !/^[A-Za-z0-9-]+$/.test(String(cloud))) throw new JiraError(`No cloud id from ${c.site}/_edge/tenant_info`)
  return `https://api.atlassian.com/ex/jira/${String(cloud)}`
}

// ------------------------------------------------------------ pictures

// os.path.realpath: as far as the path exists, its links followed, and the
// rest as written.
function realPath(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    const parent = dirname(p)
    return parent === p ? p : join(realPath(parent), basename(p))
  }
}

// Where a screenshot may come from: the test runs' folders, and the images
// store, which pasted images and copies made at propose time live in. A
// proposal's file is the agent's to write, so a path elsewhere (your
// documents) isn't uploaded, whatever it holds.
export const pictureDirs = (env: Env): string[] => [realPath(join(dir('state', env), 'runs')), realPath(file('images', env))]

const startsWith = (data: Uint8Array, magic: readonly number[]): boolean => magic.every((b, i) => data[i] === b)

const isPicture = (data: Uint8Array): boolean =>
  PICTURES.some(m => startsWith(data, m)) || (startsWith(data, [...Buffer.from('RIFF')]) && startsWith(data.subarray(8), [...Buffer.from('WEBP')]))

// The file's bytes, when it's a picture of a size Jira takes, in one of
// pictureDirs.
export function picture(path: string, env: Env): Buffer {
  const real = realPath(path)
  if (!pictureDirs(env).some(d => real === d || real.startsWith(d.endsWith(sep) ? d : `${d}${sep}`))) throw new JiraError(`Not in a test run's folder, so not uploaded: ${path}`)
  let data: Buffer
  try {
    const st = statSync(path)
    if (!st.isFile()) throw new JiraError(`No such screenshot: ${path}`)
    if (st.size > MAX_PICTURE) throw new JiraError(`Screenshot over 20 MB: ${path}`)
    data = readPlainBytes(path)
  } catch (e) {
    if (e instanceof JiraError) throw e
    if (errCode(e) === 'ENOENT' || errCode(e) === 'ENOTDIR') throw new JiraError(`No such screenshot: ${path}`)
    throw new JiraError(`Screenshot not read: ${path} (${errorMessage(e)})`)
  }
  if (data.length > MAX_PICTURE) throw new JiraError(`Screenshot over 20 MB: ${path}`)
  if (!isPicture(data)) throw new JiraError(`Not a picture, so not uploaded: ${path}`)
  return data
}

// os.path.basename: after the last /, nothing when it ends in one.
const pyBasename = (p: string): string => p.slice(p.lastIndexOf('/') + 1)

// The name each screenshot is attached under: its own, made unique within
// the comment (screens/01.png and terminal/01.png both go).
export function names(paths: readonly string[]): Map<string, string> {
  const out = new Map<string, string>()
  const seen = new Set<string>()
  for (const path of paths) {
    const base = pyBasename(path)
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

async function upload(cx: CallCx, c: JiraLogin, root: string, key: string, name: string, data: Uint8Array): Promise<void> {
  const boundary = randomBytes(16).toString('hex')
  const kind = MIME[extname(name).toLowerCase()] ?? 'application/octet-stream'
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${kind}\r\n\r\n`)
  const body = Buffer.concat([head, data, Buffer.from(`\r\n--${boundary}--\r\n`)])
  await call(cx, c, `${root}/rest/api/2/issue/${key}/attachments`, {
    method: 'POST',
    body: new Uint8Array(body),
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'X-Atlassian-Token': 'no-check' },
  })
}

// ------------------------------------------------------------ Markdown to wiki markup

// The converter's \s, \w and \d, as Python's re has them: \s takes in \x1c
// to \x1f, and \w and \d every script's letters and digits.
const S = '[\\t\\n\\v\\f\\r \\x1c-\\x1f\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]'
// The inside of \w's class, for patterns that add to it.
const W = '\\p{L}\\p{N}_'
const D = '\\p{Nd}'
const re = (source: string, flags = ''): RegExp => new RegExp(source, `u${flags}`)

const FENCE = re(`^${S}*(\`\`\`|~~~)${S}*([${W}+-]*)${S}*$`)
const HEADING = re(`^(#{1,6})${S}+(.*)$`)
const BULLET = re(`^(${S}*)[-*+]${S}+(.*)$`)
const NUMBERED = re(`^(${S}*)${D}+[.)]${S}+(.*)$`)
const IMAGE = re(`!\\[([^\\]]*)\\]\\(([^)${S.slice(1, -1)}]+)\\)`, 'g')
const LINK = re(`(?<!!)\\[([^\\]]+)\\]\\((https?://[^)${S.slice(1, -1)}]+)\\)`, 'g')
const CODE = re('`([^`]+)`', 'g')
// Wiki markup reads these as a macro, a link, a table cell or emphasis: in
// plain text they're escaped.
const WIKI_SPECIAL = re('([{}\\[\\]|])', 'g')
// What a Markdown backslash keeps literal; wiki markup's own backslash keeps
// the same ones literal there.
const MD_ESCAPE = re('\\\\([\\\\`*_{}\\[\\]()#+\\-.!|>~^])', 'g')
// # - + start a list at a line's start in wiki markup: escaped, they stay text.
const WIKI_ESCAPED = new Set('{}[]|*_!#-+')
const TABLE_ROW = re(`^${S}*\\|(.*)\\|${S}*$`)
const TABLE_RULE = re(`^${S}*\\|?(${S}*:?-+:?${S}*\\|)+${S}*(:?-+:?${S}*)?\\|?${S}*$`)
const CELL_SPLIT = re('(?<!\\\\)\\|')
// Only this module writes these, with ASCII digits.
const KEPT = re('\\x01([0-9]+)\\x01', 'g')
const BOLD_ITALIC = re(`\\*\\*\\*(?!${S})(.+?)(?<!${S})\\*\\*\\*`, 'g')
const BOLD = re('\\*\\*(.+?)\\*\\*|__(.+?)__', 'g')
const ITALIC = re(`(?<![${W}*\\x00])\\*(?!${S})(.+?)(?<!${S})\\*(?![${W}*])`, 'g')
const EDGE_SPACE = re(`^${S}+|${S}+$`, 'g')

const wikiEscape = (text: string): string => text.replace(WIKI_SPECIAL, '\\$1')
const strip = (text: string): string => text.replace(EDGE_SPACE, '')

// str.expandtabs(2), measured.
function expandedLength(s: string): number {
  let col = 0
  for (const ch of s) {
    if (ch === '\t') col += 2 - (col % 2)
    else if (ch === '\n' || ch === '\r') col = 0
    else col += 1
  }
  return col
}

// Bold and italic of plain text, which is escaped first. Markup of ours
// already made stands in it as \x01n\x01, which none of this touches.
function plain(text: string): string {
  let t = wikiEscape(text)
  t = t.replace(BOLD_ITALIC, '\x00_$1_\x00')
  t = t.replace(BOLD, (_m, a: string | undefined, b: string | undefined) => `\x00${a || b}\x00`)
  t = t.replace(ITALIC, '_$1_')
  return t.replaceAll('\x00', '*')
}

type Shown = (ref: string, caption: string) => string

// One line's Markdown inline forms. `code`, Markdown's own escapes, images
// and links are made first and kept aside as \x01n\x01, each with what it
// holds already made, so the bold or italic around any of them still reads
// as one, and nothing of theirs is escaped twice.
function inline(text: string, shown: Shown): string {
  const kept: string[] = []
  const unkeep = (s: string): string => s.replace(KEPT, (_m, n: string) => kept[Number(n)])
  const keep = (made: string): string => {
    kept.push(unkeep(made))
    return `\x01${kept.length - 1}\x01`
  }
  let t = text.replace(CODE, (_m, code: string) => keep(`{{${code}}}`))
  t = t.replace(MD_ESCAPE, (_m, ch: string) => keep(WIKI_ESCAPED.has(ch) ? `\\${ch}` : ch))
  t = t.replace(IMAGE, (_m, caption: string, ref: string) => keep(shown(ref, unkeep(caption))))
  t = t.replace(LINK, (_m, label: string, href: string) => keep(`[${wikiEscape(label)}|${href}]`))
  return unkeep(plain(t))
}

const cells = (row: string): string[] => (TABLE_ROW.exec(row)?.[1] ?? '').split(CELL_SPLIT).map(strip)

// Whether line i starts a table: a row with no row above it.
const firstRow = (lines: readonly string[], i: number): boolean => TABLE_ROW.test(lines[i]) && !(i && TABLE_ROW.test(lines[i - 1]))

// An empty cell would leave || behind, which wiki markup reads as a header
// cell's edge.
const cell = (text: string): string => text || ' '

// The comment as Jira's wiki markup. `attached` maps a screenshot's path and
// its file name to the name it was attached under; one the text names as
// ![caption](file) shows there, and the rest follow at the end.
export function wiki(markdown: string, attachedIn: ReadonlyMap<string, string> | Record<string, string>): string {
  const attached = attachedIn instanceof Map ? attachedIn : new Map(Object.entries(attachedIn))
  const used: string[] = []
  const shown: Shown = (ref, caption) => {
    const name = attached.get(ref) || attached.get(pyBasename(ref))
    // Not one of its screenshots: the text as written, as text.
    if (!name) return wikiEscape(`![${caption}](${ref})`)
    used.push(name)
    return `!${name}|thumbnail!${caption ? ` _${wikiEscape(caption)}_` : ''}`
  }
  const lines = splitLines(markdown)
  const out: string[] = []
  let fence: string | null = null
  for (const [at, line] of lines.entries()) {
    const m = FENCE.exec(line)
    if (fence !== null) {
      if (m && m[1] === fence) {
        out.push('{code}')
        fence = null
      } else out.push(line)
      continue
    }
    if (m) {
      fence = m[1]
      out.push(m[2] ? `{code:${m[2]}}` : '{code}')
      continue
    }
    // A table: its header (the row above a |---| rule) as ||h||, its rows as
    // |a|, the rule itself gone.
    if (TABLE_RULE.test(line) && at && firstRow(lines, at - 1)) continue
    if (TABLE_ROW.test(line)) {
      const row = cells(line).map(c => cell(inline(c, shown)))
      const header = firstRow(lines, at) && at + 1 < lines.length && TABLE_RULE.test(lines[at + 1])
      out.push(header ? `||${row.join('||')}||` : `|${row.join('|')}|`)
      continue
    }
    const h = HEADING.exec(line)
    const b = h ? null : BULLET.exec(line)
    const n = h || b ? null : NUMBERED.exec(line)
    if (h) out.push(`h${h[1].length}. ${inline(h[2], shown)}`)
    else if (b) out.push(`${'*'.repeat(Math.floor(expandedLength(b[1]) / 2) + 1)} ${inline(b[2], shown)}`)
    else if (n) out.push(`${'#'.repeat(Math.floor(expandedLength(n[1]) / 2) + 1)} ${inline(n[2], shown)}`)
    else out.push(inline(line, shown))
  }
  if (fence !== null) out.push('{code}')
  const rest = [...new Set(attached.values())].filter(name => !used.includes(name))
  if (rest.length) out.push('', ...rest.map(name => `!${name}|thumbnail!`))
  return out.join('\n').replace(/^\n+|\n+$/g, '')
}

// ------------------------------------------------------------ the comment

// The key of a ticket link on the hub's own site: a link elsewhere is
// refused, since the token is only ever sent to that site.
export function ticketKey(url: string, c: Pick<JiraLogin, 'site'>): string {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new JiraError(`Not a Jira ticket link: ${url}`)
  }
  const m = /\/browse\/([A-Z][A-Z0-9_]*-\d+)$/.exec(u.pathname.replace(/\/+$/, ''))
  if (!m) throw new JiraError(`Not a Jira ticket link: ${url}`)
  const site = new URL(c.site)
  if (u.protocol !== 'https:' || u.username || u.password || u.host.toLowerCase() !== site.host.toLowerCase()) throw new JiraError(`${url} isn't on the hub's Jira site (${c.site})`)
  return m[1]
}

// Attaches the screenshots, then posts the comment; gives the comment's
// link. A screenshot already on the ticket under its name and size (from an
// attempt that failed after uploading) isn't sent twice. `sources` are the
// files the agent named, which the text may name a screenshot by.
export async function comment(cx: RunCx, url: string, body: string, images: readonly string[], sources: readonly string[] = []): Promise<string> {
  const c = config(cx.env)
  const key = ticketKey(url, c)
  const root = await base(cx, c)
  const pictures = images.map(path => [path, picture(path, cx.env)] as const)
  const attached = names(pictures.map(([path]) => path))
  if (pictures.length) {
    const issue = rec(await call(cx, c, `${root}/rest/api/2/issue/${key}?fields=attachment`))
    const list = rec(issue.fields).attachment
    const have = new Set((Array.isArray(list) ? list : []).filter(isRecord).map(a => `${pyStr(a.filename)}\0${pyStr(a.size)}`))
    for (const [path, data] of pictures) {
      const name = attached.get(path) as string
      if (have.has(`${name}\0${data.length}`)) continue
      // Past the approval's time limit the next step isn't begun: a POST cut
      // off part way could post twice on a retry.
      cx.clock.inTime('attaching the screenshots')
      await upload(cx, c, root, key, name, data)
      log.info('screenshot attached', { id: key, path, bytes: data.length })
    }
  }
  // By file name only where one screenshot has it: two that share it
  // (screens/01.png, terminal/01.png) are placed by their paths.
  const count = new Map<string, number>()
  for (const p of attached.keys()) count.set(pyBasename(p), (count.get(pyBasename(p)) ?? 0) + 1)
  const lookup = new Map(attached)
  for (const [i, path] of images.entries()) {
    const source = sources[i]
    if (source && !lookup.has(source)) lookup.set(source, attached.get(path) as string)
  }
  for (const [p, n] of attached) if (count.get(pyBasename(p)) === 1) lookup.set(pyBasename(p), n)
  const text = wiki(body, lookup)
  cx.clock.inTime('posting the comment')
  const made = await call(cx, c, `${root}/rest/api/2/issue/${key}/comment`, {
    method: 'POST',
    body: JSON.stringify({ body: text }),
    headers: { 'Content-Type': 'application/json' },
  })
  const cid = isRecord(made) ? pyStr(made.id ?? '') : ''
  const link = `${c.site}/browse/${key}${cid ? `?focusedCommentId=${cid}` : ''}`
  log.info('comment posted', { id: key, comment: cid, images: pictures.length })
  return link
}

// ------------------------------------------------------------ the proposal

// The ticket where a PR would be, so the tray and the store read it the
// same way.
export function ticketInfo(url: string): Stored['pr'] {
  const m = /\/browse\/([A-Z][A-Z0-9_]*-\d+)/.exec(url)
  if (!m) throw new ProposeError(422, 'invalid', `Not a Jira ticket link: ${url}`, 'ticket')
  return { key: `jira:${m[1]}`, url, number: m[1], forge: 'jira', repo: m[1], ref: '' }
}

// Each screenshot copied into dominusd's images store, under its own name
// (which it's attached under), so the agent may delete its own.
function copyIn(env: Env, shots: readonly { real: string; data: Buffer }[]): string[] {
  const batch = join(file('images', env), 'proposals', `${Date.now()}-${randomBytes(4).toString('hex')}`)
  return shots.map(({ real, data }, i) => {
    const folder = join(batch, String(i))
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const path = join(folder, pyBasename(real))
    writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
    return path
  })
}

const expand = (p: string, env: Env): string => (p === '~' ? env.HOME || homedir() : p.startsWith('~/') ? join(env.HOME || homedir(), p.slice(2)) : p)

async function buildJira(req: Record<string, unknown>, who: Who, cx: ProposeCx) {
  const { ticket, body, images } = req
  if (typeof body !== 'string' || !body) throw new ProposeError(422, 'invalid', 'A Jira comment needs body', 'body')
  if (typeof ticket !== 'string' || !KEY.test(ticket)) throw new ProposeError(422, 'invalid', `ticket must be a Jira key such as ENG-412, not ${JSON.stringify(ticket ?? '')}`, 'ticket')
  if (images !== undefined && images !== null && !(Array.isArray(images) && images.every(i => typeof i === 'string')))
    throw new ProposeError(422, 'invalid', 'images is a list of screenshot paths', 'images')
  let site: string
  try {
    site = config(cx.env).site
  } catch (e) {
    if (e instanceof JiraError) throw new ProposeError(422, 'forge-failed', e.message)
    throw e
  }
  const pr = ticketInfo(browseUrl(site, ticket))
  const shots: { real: string; data: Buffer }[] = []
  for (const given of (images ?? []) as string[]) {
    const path = expand(given, cx.env)
    if (!isAbsolute(path)) throw new ProposeError(422, 'invalid', `A screenshot is named by its absolute path, not ${given}`, 'images')
    const real = realPath(resolve(path))
    try {
      shots.push({ real, data: picture(real, cx.env) })
    } catch (e) {
      if (e instanceof JiraError) throw new ProposeError(422, 'invalid', e.message, 'images')
      throw e
    }
  }
  const copies = copyIn(cx.env, shots)
  const n = copies.length
  return {
    kind: 'jira',
    title: `Comment on ${pr.number}${n ? ` with ${n} screenshot${n !== 1 ? 's' : ''}` : ''}`,
    // One pending comment per session: a tester's evidence proposed again
    // replaces its own, never a worker's comment on the same ticket.
    key: `jira:${who.session}`,
    pr,
    body,
    images: copies,
    image_sources: shots.map(s => s.real),
    where: pr.repo,
  }
}

// An approved comment, as approved, posted.
async function posted(p: Stored, cx: RunCx): Promise<Ran> {
  const images = Array.isArray(p.images) ? p.images.map(String) : []
  const sources = Array.isArray(p.image_sources) ? p.image_sources.map(String) : []
  const link = await comment(cx, String(p.pr.url), typeof p.body === 'string' ? p.body : '', images, sources)
  return { message: `Posted to ${pyStr(p.pr.number)}`, extra: { url: link } }
}

export const jira: Kind = { kinds: ['jira'], isEditable: true, build: buildJira, run: posted }
