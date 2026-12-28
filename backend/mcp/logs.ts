import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { errCode, logger, warnOnce } from '../core/log.ts'
import { NO_FSMONITOR } from '../core/git.ts'
import { type RunResult, run } from '../core/proc.ts'
import { kibanaKey } from '../settings/env.ts'

const log = logger('mcp')

const LOG_CALL =
  /\b(log|logger|logging|_log|console|slog|zap|zerolog|klog|glog|winston|pino|Log|LOG|Logger|Rails\.logger)\b\s*\.\s*\w+(\s*\(|\s+["'`])|\b(fmt\.Print\w*|log\.Print\w*|print|println|printf|puts|warn|die)\s*[( ]|\b(info|warn|error|debug|trace)!\s*\(/
const STRING = /f?"((?:[^"\\]|\\.)*)"|f?'((?:[^'\\]|\\.)*)'|`([^`]*)`/g
const PLACEHOLDER = /\{[^}]*\}|\$\{[^}]*\}|#\{[^}]*\}|\$\w+|%[-+ #0-9.]*[a-zA-Z]|\\[nt]/
const SKIP_FILES = /\.(md|txt|json|ya?ml|toml|lock|csv)$/
const ESCAPED = /\\(["'`\\])/g
const MIN_FRAGMENT = 8
const MAX_CALL_LINES = 6
const GIT_MS = 60_000

export type Marker = { where: string; text: string; regex: string }
type Line = [path: string, lineNo: number, text: string]

const SPECIAL = new Set('()[]{}?*+-|^$\\.&~# \t\n\r\v\f')
export const pyEscape = (s: string): string => [...s].map(c => (SPECIAL.has(c) ? `\\${c}` : c)).join('')

const stripEnds = (s: string): string => s.replace(/^[ :=,-]+|[ :=,-]+$/g, '')

export function fragment(line: string): string | null {
  let best = ''
  for (const m of line.matchAll(STRING)) {
    const literal = m[1] ?? m[2] ?? m[3] ?? ''
    for (const raw of literal.split(PLACEHOLDER)) {
      const piece = stripEnds(raw.replace(ESCAPED, '$1'))
      if (piece.length > best.length) best = piece
    }
  }
  return best.length >= MIN_FRAGMENT ? best : null
}

const openParens = (text: string): boolean => {
  const code = text.replace(STRING, '""')
  return (code.match(/\(/g)?.length ?? 0) > (code.match(/\)/g)?.length ?? 0)
}

function callText(lines: readonly Line[], i: number): string {
  let [path, lineNo, call] = lines[i]
  for (const [nextPath, nextNo, nextText] of lines.slice(i + 1, i + MAX_CALL_LINES)) {
    if (fragment(call) || !openParens(call) || nextPath !== path || nextNo !== lineNo + 1) break
    call += ` ${nextText.trim()}`
    lineNo = nextNo
  }
  return call
}

export function markers(lines: readonly Line[]): Marker[] {
  const seen = new Set<string>()
  const out: Marker[] = []
  lines.forEach(([path, lineNo, text], i) => {
    if (SKIP_FILES.test(path) || !LOG_CALL.test(text)) return
    const frag = fragment(callText(lines, i))
    if (!frag || seen.has(frag)) return
    seen.add(frag)
    out.push({ where: `${path}:${lineNo}`, text: frag, regex: pyEscape(frag) })
  })
  return out
}

export type Git = (cwd: string, args: string[]) => Promise<RunResult>

const gitIn: Git = async (cwd, args) => {
  const base = ['git', ...NO_FSMONITOR, '-C', cwd]
  const listed = await run([...base, 'config', '--null', '--name-only', '--get-regexp', '^filter\\.'], { timeout: GIT_MS })
  const drivers = new Set(listed.out.split('\0').map(k => /^filter\.(.+)\.[^.]+$/.exec(k)?.[1]).filter((d): d is string => Boolean(d)))
  const off = [...drivers].flatMap(d => ['-c', `filter.${d}.clean=`, '-c', `filter.${d}.smudge=`, '-c', `filter.${d}.process=`, '-c', `filter.${d}.required=false`])
  return run(['git', ...NO_FSMONITOR, ...off, '-C', cwd, ...args], { timeout: GIT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
}

export class MarkerError extends Error {}

async function baseRef(git: Git, cwd: string, base?: string): Promise<string> {
  const candidates = base ? [base] : []
  const head = await git(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  if (head.ok) candidates.push(head.out.trim())
  candidates.push('origin/main', 'origin/master', 'main', 'master')
  for (const ref of candidates) {
    if (ref.startsWith('-')) continue
    if (!(await git(cwd, ['rev-parse', '--verify', '--quiet', ref])).ok) continue
    const mb = await git(cwd, ['merge-base', ref, 'HEAD'])
    if (mb.ok) return mb.out.trim()
  }
  throw new MarkerError('no base branch found; pass base')
}

async function addedLines(git: Git, cwd: string, base: string): Promise<Line[]> {
  const diff = await git(cwd, ['-c', 'core.quotePath=false', 'diff', '--unified=0', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--src-prefix=a/', '--dst-prefix=b/', base])
  if (diff.code === 'ETIMEDOUT' || (diff.exit === null && !diff.ok)) throw new MarkerError(`git diff did not finish in ${GIT_MS / 1000} s`)
  const out: Line[] = []
  let path: string | null = null
  let lineNo = 0
  for (const raw of diff.out.split('\n')) {
    if (raw.startsWith('+++ ')) path = raw.startsWith('+++ b/') ? raw.slice(6) : null
    else if (raw.startsWith('@@')) lineNo = Number(/\+(\d+)/.exec(raw)?.[1] ?? 0)
    else if (raw.startsWith('+') && path) out.push([path, lineNo++, raw.slice(1)])
  }
  return [...out, ...(await untrackedLines(git, cwd))]
}

async function untrackedLines(git: Git, cwd: string): Promise<Line[]> {
  const top = await git(cwd, ['rev-parse', '--show-toplevel'])
  if (!top.ok) return []
  const listed = await git(cwd, ['ls-files', '--others', '--exclude-standard', '--full-name', '-z', ':/'])
  const out: Line[] = []
  for (const path of listed.out.split('\0').filter(Boolean)) {
    if (path.endsWith('/')) continue
    const full = join(top.out.trim(), path)
    let data: Buffer
    try {
      data = readFileSync(full)
    } catch (err) {
      if (errCode(err) !== 'EISDIR') warnOnce(log, 'untracked file unreadable, so its log messages are left out', err, { path: full })
      continue
    }
    if (data.includes(0)) continue
    data
      .toString('utf8')
      .split(/\r?\n/)
      .forEach((text, i, all) => {
        if (i < all.length - 1 || text) out.push([path, i + 1, text])
      })
  }
  return out
}

export async function changeMarkers(cwd: string, base?: string, git: Git = gitIn): Promise<Marker[]> {
  const inside = await git(cwd, ['rev-parse', '--is-inside-work-tree'])
  if (!inside.ok) throw new MarkerError(`${cwd} is not in a git work tree`)
  return markers(await addedLines(git, cwd, await baseRef(git, cwd, base)))
}

type Rison = boolean | null | number | string | Rison[] | { [k: string]: Rison }

export function rison(v: Rison): string {
  if (v === true) return '!t'
  if (v === false) return '!f'
  if (v === null) return '!n'
  if (typeof v === 'number') return String(v)
  if (typeof v === 'string') return `'${v.replace(/!/g, '!!').replace(/'/g, "!'")}'`
  if (Array.isArray(v)) return `!(${v.map(rison).join(',')})`
  return `(${Object.entries(v)
    .map(([k, x]) => `${k}:${rison(x)}`)
    .join(',')})`
}

const quote = (s: string): string => encodeURIComponent(s).replace(/%2C/g, ',').replace(/%3A/g, ':').replace(/%40/g, '@')

export function isoUtc(text: string): string {
  const zoned = /([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(text.trim()) || !/T|\d{2}:\d{2}/.test(text)
  const d = new Date(zoned ? text.trim() : `${text.trim()}Z`)
  if (Number.isNaN(d.getTime())) throw new LinkError(`${text} is not an ISO 8601 time`)
  return `${d.toISOString().slice(0, 19)}.000Z`
}

export class LinkError extends Error {}

export type LinkAsk = { kibana: string; space?: string; from: string; to: string; esql?: string; kql?: string; dataView?: string; columns?: string[] }
type TimeRange = { from: string; to: string }

const baseUrl = (kibana: string, space?: string): string => {
  const k = kibana.replace(/\/+$/, '')
  return space && space !== 'default' ? `${k}/s/${space}` : k
}

export function timeRange(ask: LinkAsk): TimeRange {
  if (!/^https?:\/\//.test(ask.kibana)) throw new LinkError('kibana must start with http:// or https://')
  if ((ask.esql === undefined) === (ask.kql === undefined)) throw new LinkError('give esql or kql, not both')
  if (ask.kql !== undefined && !ask.dataView) throw new LinkError("kql needs dataView (the data view's saved object id)")
  const range = { from: isoUtc(ask.from), to: isoUtc(ask.to) }
  if (range.from >= range.to) throw new LinkError('from must be before to')
  return range
}

export function fullLink(ask: LinkAsk, range: TimeRange): string {
  const g: Rison = { filters: [], refreshInterval: { pause: true, value: 0 }, time: range }
  const a: Rison =
    ask.esql !== undefined
      ? { dataSource: { type: 'esql' }, query: { esql: ask.esql } }
      : {
          columns: ask.columns ?? [],
          dataSource: { dataViewId: ask.dataView ?? '', type: 'dataView' },
          filters: [],
          interval: 'auto',
          query: { language: 'kuery', query: ask.kql ?? '' },
          sort: [['@timestamp', 'desc']],
        }
  return `${baseUrl(ask.kibana, ask.space)}/app/discover#/?_g=${quote(rison(g))}&_a=${quote(rison(a))}`
}

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; redirect: 'manual'; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

export async function shortLink(ask: LinkAsk, range: TimeRange, key = kibanaKey(), fetchFn: Fetch = fetch): Promise<{ link: string } | { err: string }> {
  if (!key) return { err: 'KIBANA_API_KEY is not set' }
  const base = baseUrl(ask.kibana, ask.space)
  if (!base.startsWith('https://')) return { err: 'short link failed: the API key only goes to an https:// Kibana' }
  const params: Record<string, unknown> = { timeRange: range }
  if (ask.esql !== undefined) params.query = { esql: ask.esql }
  else Object.assign(params, { dataViewId: ask.dataView, columns: ask.columns ?? [], query: { language: 'kuery', query: ask.kql } })
  try {
    const res = await fetchFn(`${base}/api/short_url`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'kbn-xsrf': 'true', authorization: `ApiKey ${key}` },
      body: JSON.stringify({ locatorId: 'DISCOVER_APP_LOCATOR', params, humanReadableSlug: true }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) return { err: `short link failed: Kibana answered ${res.status}` }
    const slug = ((await res.json()) as { slug?: unknown }).slug
    if (typeof slug !== 'string' || !slug) return { err: 'short link failed: no slug in the answer' }
    return { link: `${base}/r/s/${slug}` }
  } catch (err) {
    return { err: `short link failed: ${err instanceof Error ? err.message : String(err)}` }
  }
}
