import { parseJson } from './parse.ts'

export const Level = { Error: 'error', Warn: 'warn', Info: 'info', Debug: 'debug' } as const
export type Level = (typeof Level)[keyof typeof Level]
export const LEVELS: readonly Level[] = Object.values(Level)
export type FieldValue = string | number | boolean | null
export type Fields = Record<string, FieldValue>

export const LogLineKind = { Line: 'line', Event: 'event' } as const
export type LogLineKind = (typeof LogLineKind)[keyof typeof LogLineKind]
export type LogLine = {
  ref: string
  at: number
  place: string
  pod: string
  short: string
  container: string
  level: Level
  text: string
  kind: LogLineKind
  head: string | null
}

const ERROR_WORDS =
  /\b(error|exception|traceback|fatal|panic|critical|unhandled|uncaught|failed|failure|refused|timed? ?out|deadlock|oom|out of memory|killed|segmentation fault|stack ?trace)\b|"level"\s*:\s*"(error|fatal|critical)"|\blevel=(error|fatal|crit)|\b(status|code)[=:"\s]+5\d\d\b|"\s5\d\d\s/i
const ERROR_CLASS = /\b[A-Z]\w*(?:Error|Exception)(?::|$)/
const BENIGN = /\b(0|no) (errors?|failures?)\b|\berrors?[=:]\s*(0|nil|none|null|\[\])\b/i
const CONTINUATION = /^(\s+\S|at |Caused by|File "|\.\.\. \d+ more)/
const EXCEPTION_LINE = /^(?:[a-z_]\w*\.)*[A-Z]\w*(?:Error|Exception)(?::|$)/

export const isError = (text: string): boolean => ERROR_WORDS.test(text) || ERROR_CLASS.test(text)
export const isBenign = (text: string): boolean => BENIGN.test(text)
export const isContinuation = (text: string): boolean => CONTINUATION.test(text)
export const isExceptionLine = (text: string): boolean => EXCEPTION_LINE.test(text)

export function normalize(text: string): string {
  return text
    .replace(/(?<![a-z0-9])[0-9a-f]{8}-[0-9a-f-]{27}(?![a-z0-9])/gi, '<uuid>')
    .replace(/(?<![a-z0-9])[0-9a-f]{12,}(?![a-z0-9])/gi, '<hex>')
    .replace(/(?<![a-z0-9])(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,11}(?![a-z0-9])/gi, '<hex>')
    .replace(/\d+/g, '<n>')
}

const WORDS: readonly [Level, RegExp][] = [
  [Level.Error, /^(error|err|fatal|critical|crit|panic|alert|emerg\w*|severe)$/i],
  [Level.Warn, /^warn(ing)?$/i],
  [Level.Info, /^(info|information|notice|log)$/i],
  [Level.Debug, /^(debug|trace|verbose|fine\w*)$/i],
]
const wordLevel = (word: string): Level | null => WORDS.find(([, re]) => re.test(word))?.[0] ?? null
const numberLevel = (n: number): Level => (n >= 50 ? Level.Error : n >= 40 ? Level.Warn : n >= 30 ? Level.Info : Level.Debug)

const LEVEL_KEYS = ['level', 'severity', 'lvl', 'loglevel', 'log.level', 'levelname']
const MARKED = /(?:^|[\s[(|"])(ERROR|ERR|FATAL|CRITICAL|PANIC|WARN|WARNING|INFO|NOTICE|DEBUG|TRACE|LOG|error|warn|warning|info|debug|trace)(?=[\])|:]|\s{2,}|\s*$)|(?:^|\s)(ERROR|FATAL|CRITICAL|WARN|WARNING|INFO|DEBUG|TRACE)\s/
const KLOG = /^([EFWI])\d{4} \d\d:/
const KLOG_LEVEL: Record<string, Level> = { E: Level.Error, F: Level.Error, W: Level.Warn, I: Level.Info }
const LOOK_IN = 100

export function levelOf(text: string, fields: Fields): Level {
  for (const key of LEVEL_KEYS) {
    const v = fields[key]
    if (typeof v === 'number') return numberLevel(v)
    const named = typeof v === 'string' ? wordLevel(v) : null
    if (named) return named
  }
  const klog = KLOG.exec(text)
  if (klog) return KLOG_LEVEL[klog[1] ?? 'I'] ?? Level.Info
  const marked = MARKED.exec(text.slice(0, LOOK_IN))
  const named = marked ? wordLevel(marked[1] ?? marked[2] ?? '') : null
  if (named) return named
  return isError(text) && !isBenign(text) ? Level.Error : Level.Info
}

const MOST_FIELDS = 200
const DEEPEST = 8
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function flatten(v: Record<string, unknown>, into: Fields, under = '', depth = 0): void {
  for (const [k, x] of Object.entries(v)) {
    if (Object.keys(into).length >= MOST_FIELDS) return
    const path = under ? `${under}.${k}` : k
    if (isObject(x) && depth < DEEPEST) flatten(x, into, path, depth + 1)
    else if (typeof x === 'number' && !Number.isFinite(x)) into[path] = String(x)
    else into[path] = x === null || typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? x : JSON.stringify(x)
  }
}

const PAIR = /(?:^|[\s,;([{])([A-Za-z_][\w.-]{0,60})=("(?:[^"\\]|\\.)*"|[^\s,;)\]}]+)/g
const NUMBER = /^-?\d+(\.\d+)?$/

const plainValue = (raw: string): FieldValue => {
  const s = raw.startsWith('"') && raw.endsWith('"') && raw.length > 1 ? raw.slice(1, -1) : raw
  return NUMBER.test(s) && s.length < 16 ? Number(s) : s
}

export function jsonOf(text: string): Record<string, unknown> | null {
  const at = text.indexOf('{')
  if (at < 0 || !text.trimEnd().endsWith('}') || (at > 0 && text.slice(0, at).trimEnd().endsWith('='))) return null
  const v = parseJson(text.slice(at))
  return v.ok && isObject(v.value) ? v.value : null
}

export function parseFields(text: string): Fields {
  const out: Fields = Object.create(null)
  const json = jsonOf(text)
  if (json) flatten(json, out)
  const plain = json ? text.slice(0, text.indexOf('{')) : text
  for (const m of plain.matchAll(PAIR)) {
    if (Object.keys(out).length >= MOST_FIELDS) break
    out[m[1] ?? ''] ??= plainValue(m[2] ?? '')
  }
  return out
}

const known = new WeakMap<object, Fields>()
export function fieldsOf(line: Pick<LogLine, 'text'>): Fields {
  let f = known.get(line)
  if (!f) {
    f = parseFields(line.text)
    known.set(line, f)
  }
  return f
}

const OPS = ['>=', '<=', '!=', '>', '<', '='] as const
type Op = (typeof OPS)[number]
export const TermKind = { Text: 'text', Regex: 'regex', Field: 'field' } as const
export type TermKind = (typeof TermKind)[keyof typeof TermKind]
export type Term = { not: boolean } & ({ kind: typeof TermKind.Text; text: string } | { kind: typeof TermKind.Regex; re: RegExp } | { kind: typeof TermKind.Field; path: string; op: Op; value: string; raw: string })
export type Query = { terms: Term[] }

const TOKEN = /-?[A-Za-z_@][\w.@/-]*(?:[:<>=!]{1,3})"(?:[^"\\]|\\.)*"|-?"(?:[^"\\]|\\.)*"|-?\/(?:[^/\\]|\\.)+\/[imsu]{0,4}(?=\s|$)|\S+/g
const REGEX = /^\/((?:[^/\\]|\\.)+)\/([imsu]{0,4})$/
const FIELD = /^([A-Za-z_@][\w.@/-]*)(?::(>=|<=|!=|>|<|=)?|(>=|<=|!=|>|<|=))(.+)$/

export class QueryError extends Error {}

const unquoted = (v: string): string => (/^"[\s\S]*"$/.test(v) && v.length > 1 ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v)
const NESTED = /\((?:[^()\\]|\\.)*(?:[+*]|\{\d+,\d*\})(?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,\d*\})/
export const isSlowRegex = (q: Query): boolean => q.terms.some(t => t.kind === TermKind.Regex && NESTED.test(t.re.source))

function termOf(token: string): Term {
  const not = token.length > 1 && token.startsWith('-')
  const body = not ? token.slice(1) : token
  if (body.length > 1 && body.startsWith('"') && body.endsWith('"')) return { not, kind: 'text', text: body.slice(1, -1).replace(/\\(.)/g, '$1').toLowerCase() }
  const re = REGEX.exec(body)
  if (re) {
    try {
      return { not, kind: 'regex', re: new RegExp(re[1] ?? '', [...new Set(`${re[2] ?? ''}i`)].join('')) }
    } catch (err) {
      throw new QueryError(err instanceof Error ? err.message : String(err))
    }
  }
  const f = FIELD.exec(body)
  if (f && !(f[4] ?? '').startsWith('//')) return { not, kind: 'field', path: f[1] ?? '', op: (f[2] ?? f[3] ?? '=') as Op, value: unquoted(f[4] ?? ''), raw: body.toLowerCase() }
  return { not, kind: 'text', text: body.toLowerCase() }
}

export const parseQuery = (q: string): Query => ({ terms: (q.match(TOKEN) ?? []).map(termOf) })

function compare(have: FieldValue, op: Op, want: string): boolean {
  if (op === '>=' || op === '<=' || op === '>' || op === '<') {
    const a = Number(have)
    const b = Number(want)
    if (have === null || have === '' || Number.isNaN(a) || Number.isNaN(b)) return false
    return op === '>=' ? a >= b : op === '<=' ? a <= b : op === '>' ? a > b : a < b
  }
  const s = String(have).toLowerCase()
  const w = want.toLowerCase()
  const same = w.endsWith('*') ? s.startsWith(w.slice(0, -1)) : s === w
  return op === '!=' ? !same : same
}

type Matched = Pick<LogLine, 'text' | 'level' | 'pod' | 'short' | 'container'>

function holds(t: Term, line: Matched, lower: string): boolean {
  if (t.kind === TermKind.Text) return lower.includes(t.text)
  if (t.kind === TermKind.Regex) return t.re.test(line.text)
  if (t.path === 'level') return compare(line.level, t.op, t.value)
  if (t.path === 'pod') return compare(line.pod, t.op, t.value) || compare(line.short, t.op, t.value)
  if (t.path === 'container') return compare(line.container, t.op, t.value)
  const have = fieldsOf(line)[t.path]
  return have === undefined ? lower.includes(t.raw) : compare(have, t.op, t.value)
}

export function matches(line: Matched, query: Query): boolean {
  if (!query.terms.length) return true
  const lower = line.text.toLowerCase()
  return query.terms.every(t => holds(t, line, lower) !== t.not)
}

export const hasRegex = (q: Query): boolean => q.terms.some(t => t.kind === TermKind.Regex)
