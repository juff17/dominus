import { P, PODS, hueAt } from '../../../palette.ts'
import { type FieldValue, type Level, type LogLine, type Query, QueryError, TermKind, fieldsOf, isSlowRegex, jsonOf, matches, parseQuery } from '../../../../../backend/core/logline.ts'
import { decodePart } from '../../../../../backend/core/parse.ts'

export type { Level, LogLine }
export const RowKind = { Line: 'line', Event: 'event', Note: 'note', Draft: 'draft', Pair: 'pair' } as const
export type RowKind = (typeof RowKind)[keyof typeof RowKind]
export type LineRow = { key: string; kind: typeof RowKind.Line; line: LogLine; folded: readonly string[]; more: number; isOpen: boolean; isMore: boolean }
export type EventRow = { key: string; kind: typeof RowKind.Event; line: LogLine }
export type Asked = { id: string; refs: readonly string[] }
export type NoteRow = { key: string; kind: typeof RowKind.Note; id: string }
export type DraftRow = { key: string; kind: typeof RowKind.Draft }
export type Row = LineRow | EventRow | NoteRow | DraftRow
export type PairRow = { key: string; kind: typeof RowKind.Pair; at: number; isFirst: boolean; left: LineRow | EventRow | null; right: LineRow | EventRow | null } | NoteRow | DraftRow

export function readQuery(text: string): { query: Query; error: string } {
  try {
    const query = parseQuery(text)
    if (isSlowRegex(query)) return { query: parseQuery(''), error: 'A repeat inside a repeat, such as (a+)+, can take forever. Write it without one' }
    return { query, error: '' }
  } catch (err) {
    if (!(err instanceof QueryError)) throw err
    return { query: parseQuery(''), error: err.message.replace(/^Invalid regular expression: /, '') }
  }
}

export type Shape = { query: Query; off: ReadonlySet<Level>; open: ReadonlySet<string>; hasEvents: boolean }

export function lineRows(lines: readonly LogLine[], s: Shape): (LineRow | EventRow)[] {
  const out: (LineRow | EventRow)[] = []
  const heads = new Map<string, LineRow>()
  const under = new Map<string, LineRow[]>()
  const isPlain = !s.query.terms.length && !s.off.size
  for (const line of lines) {
    if (line.kind === RowKind.Event) {
      if (s.hasEvents) out.push({ key: line.ref, kind: 'event', line })
      continue
    }
    const head = line.head ? heads.get(line.head) : undefined
    if (line.head && head) {
      head.more++
      if (!head.isOpen) head.folded = [...head.folded, line.ref]
      if (head.isOpen) under.set(head.key, [...(under.get(head.key) ?? []), { key: line.ref, kind: 'line', line, folded: [], more: 0, isOpen: false, isMore: true }])
      continue
    }
    if (!isPlain && (s.off.has(line.level) || !matches(line, s.query))) continue
    const row: LineRow = { key: line.ref, kind: 'line', line, folded: [], more: 0, isOpen: s.open.has(line.ref), isMore: line.head !== null }
    if (!line.head) heads.set(line.ref, row)
    out.push(row)
  }
  return under.size ? out.flatMap(r => [r, ...(under.get(r.key) ?? [])]) : out
}

const isLine = (row: LineRow | EventRow | null): boolean => row?.kind === RowKind.Line
export const hasLines = (rows: readonly (LineRow | EventRow | Extract<PairRow, { kind: 'pair' }>)[]): boolean => rows.some(r => (r.kind === RowKind.Pair ? isLine(r.left) || isLine(r.right) : isLine(r)))

export const refsIn = (row: LineRow | EventRow | null): string[] => (row?.kind === RowKind.Line ? [row.key, ...row.folded] : [])

export const keyOfRef = (rows: readonly (LineRow | EventRow)[], ref: string): string | null => rows.find(r => r.key === ref || refsIn(r).includes(ref))?.key ?? null

export function notesOff(rows: readonly (LineRow | EventRow)[], notes: readonly Asked[]): Set<string> {
  const shown = new Set(rows.flatMap(refsIn))
  return new Set(notes.filter(n => !shown.has(n.refs.at(-1) ?? '')).map(n => n.id))
}

export function withNotes<T extends { key: string; kind: string }>(rows: readonly T[], refsOf: (row: T) => string[], notes: readonly Asked[], draftAt: string | null): (T | NoteRow | DraftRow)[] {
  if (!notes.length && !draftAt) return [...rows]
  const under = new Map<string, string[]>()
  for (const n of notes) {
    const last = n.refs.at(-1)
    if (last) under.set(last, [...(under.get(last) ?? []), n.id])
  }
  return rows.flatMap((row): (T | NoteRow | DraftRow)[] => {
    const refs = refsOf(row)
    const ids = refs.flatMap(r => under.get(r) ?? [])
    return [row, ...ids.map((id): NoteRow => ({ key: `note-${id}`, kind: 'note', id })), ...(draftAt && refs.includes(draftAt) ? [{ key: 'draft', kind: 'draft' } as DraftRow] : [])]
  })
}

const second = (at: number): number => Math.floor(at / 1000)
export function pairRows(left: readonly (LineRow | EventRow)[], right: readonly (LineRow | EventRow)[]): Extract<PairRow, { kind: 'pair' }>[] {
  const out: Extract<PairRow, { kind: 'pair' }>[] = []
  let i = 0
  let j = 0
  while (i < left.length || j < right.length) {
    const a = left[i]
    const b = right[j]
    const at = Math.min(a ? second(a.line.at) : Number.POSITIVE_INFINITY, b ? second(b.line.at) : Number.POSITIVE_INFINITY)
    let isFirst = true
    for (;;) {
      const l = left[i] && second(left[i]?.line.at ?? 0) <= at ? left[i] : undefined
      const r = right[j] && second(right[j]?.line.at ?? 0) <= at ? right[j] : undefined
      if (!l && !r) break
      out.push({ key: `${l?.key ?? ''}|${r?.key ?? ''}`, kind: 'pair', at: at * 1000, isFirst, left: l ?? null, right: r ?? null })
      if (l) i++
      if (r) j++
      isFirst = false
    }
  }
  return out
}

export const PartTone = { Ink: 'ink', Key: 'key', Value: 'value' } as const
export type PartTone = (typeof PartTone)[keyof typeof PartTone]
export type Part = { text: string; tone: PartTone }
const PAIR = /([A-Za-z_][\w.-]*)=("(?:[^"\\]|\\.)*"|\S+)/g
const STARTS = /^\s*[A-Za-z_][\w.-]*=/
const MESSAGE = ['msg', 'message', 'event', 'error']
const SAID = new Set(['level', 'severity', 'lvl', 'time', 'ts', 'timestamp', '@timestamp', ...MESSAGE])

const said = (v: FieldValue): string => (typeof v === 'string' && /[\s"]/.test(v) ? JSON.stringify(v) : String(v))

const parted = new WeakMap<LogLine, Part[]>()
export function partsOf(line: LogLine): Part[] {
  const had = parted.get(line)
  if (had) return had
  const parts = readParts(line)
  parted.set(line, parts)
  return parts
}

function readParts(line: LogLine): Part[] {
  const json = jsonOf(line.text)
  const fields = fieldsOf(line)
  const key = MESSAGE.find(k => typeof fields[k] === 'string')
  const isPairs = !json && key !== undefined && STARTS.test(line.text)
  if (json || isPairs) {
    const before = json ? line.text.slice(0, line.text.indexOf('{')).trim() : ''
    const message = [before, key ? String(fields[key]) : ''].filter(Boolean).join(' ')
    const rest = Object.entries(fields).filter(([k]) => !SAID.has(k) || (k !== key && MESSAGE.includes(k)))
    return [...(message ? [{ text: `${message} `, tone: PartTone.Ink } as Part] : []), ...rest.flatMap(([k, v]): Part[] => [{ text: `${k}=`, tone: PartTone.Key }, { text: `${said(v)} `, tone: PartTone.Value }])]
  }
  const out: Part[] = []
  let at = 0
  for (const m of line.text.matchAll(PAIR)) {
    if (m.index > at) out.push({ text: line.text.slice(at, m.index), tone: PartTone.Ink })
    out.push({ text: `${m[1]}=`, tone: PartTone.Key }, { text: m[2] ?? '', tone: PartTone.Value })
    at = m.index + m[0].length
  }
  if (at < line.text.length) out.push({ text: line.text.slice(at), tone: PartTone.Ink })
  return out
}

export function marksOf(text: string, query: Query): { text: string; isHit: boolean }[] {
  const words = query.terms.flatMap(t => (!t.not && t.kind === TermKind.Text && t.text ? [t.text] : []))
  if (!words.length) return [{ text, isHit: false }]
  const lower = text.toLowerCase()
  const out: { text: string; isHit: boolean }[] = []
  let at = 0
  while (at < text.length) {
    const next = words.map(w => ({ w, i: lower.indexOf(w, at) })).filter(x => x.i >= 0).sort((a, b) => a.i - b.i || b.w.length - a.w.length)[0]
    if (!next) break
    if (next.i > at) out.push({ text: text.slice(at, next.i), isHit: false })
    out.push({ text: text.slice(next.i, next.i + next.w.length), isHit: true })
    at = next.i + next.w.length
  }
  if (at < text.length) out.push({ text: text.slice(at), isHit: false })
  return out
}

export type FieldNode = { name: string; path: string; children: FieldNode[]; values: { value: string; count: number }[]; distinct: number; range: [number, number] | null; count: number }
const MOST_READ = 2000
const MOST_VALUES = 500

export function fieldTree(lines: readonly LogLine[]): FieldNode[] {
  const seen = new Map<string, Map<string, number>>()
  for (const line of lines.slice(-MOST_READ)) {
    if (line.kind === RowKind.Event || line.head) continue
    for (const [path, v] of Object.entries(fieldsOf(line))) {
      const values = seen.get(path) ?? new Map<string, number>()
      const key = String(v)
      if (values.has(key) || values.size < MOST_VALUES) values.set(key, (values.get(key) ?? 0) + 1)
      seen.set(path, values)
    }
  }
  const roots: FieldNode[] = []
  const all = new Map<string, FieldNode>()
  const nodeAt = (path: string): FieldNode => {
    const had = all.get(path)
    if (had) return had
    const at = path.lastIndexOf('.')
    const node: FieldNode = { name: path.slice(at + 1), path, children: [], values: [], distinct: 0, range: null, count: 0 }
    all.set(path, node)
    if (at > 0) nodeAt(path.slice(0, at)).children.push(node)
    else roots.push(node)
    return node
  }
  for (const [path, values] of seen) {
    const node = nodeAt(path)
    node.distinct = values.size
    node.count = [...values.values()].reduce((n, x) => n + x, 0)
    const numbers = [...values.keys()].map(Number)
    if (values.size > 3 && numbers.every(Number.isFinite)) node.range = [Math.min(...numbers), Math.max(...numbers)]
    node.values = [...values].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count).slice(0, 8)
  }
  const sort = (list: FieldNode[]): FieldNode[] => list.map(n => ({ ...n, children: sort(n.children) })).sort((a, b) => Number(b.children.length > 0) - Number(a.children.length > 0) || a.name.localeCompare(b.name))
  return sort(roots)
}

export const sayField = (n: FieldNode): string => {
  if (n.children.length && !n.distinct) return `${n.children.length} field${n.children.length === 1 ? '' : 's'}`
  if (n.range) return `${n.range[0]} to ${n.range[1]}`
  if (n.distinct > 3) return `${n.distinct}${n.distinct >= MOST_VALUES ? '+' : ''} values`
  return n.values.map(v => `${v.value.length > 18 ? `${v.value.slice(0, 17)}…` : v.value} (${v.count})`).join('   ')
}

export const termFor = (path: string, value: string): string => `${path}:${/[\s"]/.test(value) ? JSON.stringify(value) : value}`
export function withTerm(text: string, term: string): string {
  const words = text.trim()
  return ` ${words} `.includes(` ${term} `) ? words : [words, term].filter(Boolean).join(' ')
}

const STAMP = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g
export const sayCut = (why: string, now = Date.now()): string => ended(why.replace(STAMP, at => moment(Date.parse(at), now)).replace('Give from and to for older lines', 'Pick a time range for older lines'))

const ended = (text: string): string => (/[.…?!]$/.test(text) ? text : `${text}.`)

const two = (n: number): string => String(n).padStart(2, '0')
export function clock(ms: number, hasMs = false): string {
  const d = new Date(ms)
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}${hasMs ? `.${String(d.getMilliseconds()).padStart(3, '0')}` : ''}`
}
export function moment(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const n = new Date(now)
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`
  if (d.toDateString() === n.toDateString()) return hm
  return now - ms < 6 * 86_400_000 && now > ms ? `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${hm}` : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${hm}`
}

const decoded = (seg: string): string => {
  const part = decodePart(seg)
  return part.ok ? part.value : seg
}
export const envOfLine = (line: Pick<LogLine, 'place'>): string => decoded(line.place.split('/')[0] ?? '')
export const pathOf = (place: string): string[] => place.split('/').filter(Boolean).map(decoded)
export const placeOf = (path: readonly string[]): string => path.map(s => s.replace(/[%/\s]/g, c => encodeURIComponent(c))).join('/')
export const nameOf = (seg: string): string => (seg === '_other' ? 'other containers' : seg.replace(/^(statefulset|daemonset|cronjob|job|deployment):/, ''))
export const isLocal = (path: readonly string[]): boolean => path[0] === 'local'
export const serviceDepth = (path: readonly string[]): number => (isLocal(path) ? 2 : 3)
export const isReadable = (path: readonly string[]): boolean => path.length >= serviceDepth(path)
export const serviceName = (path: readonly string[]): string => nameOf(path[Math.min(path.length, 3) - 1] ?? '')

export function podColor(name: string): string {
  return PODS[hueAt(name, PODS.length)] ?? P.gray7
}

export const plainText = (lines: readonly LogLine[]): string => lines.map(l => `${new Date(l.at).toISOString()} ${l.short} ${l.text}`).join('\n')

export function merged(a: readonly LogLine[], b: readonly LogLine[], most: number, keep: ReadonlySet<string> = new Set()): LogLine[] {
  const have = new Set(a.map(l => l.ref))
  const fresh = a.length ? b.filter(l => !have.has(l.ref)) : [...b]
  if (!fresh.length) return a as LogLine[]
  const last = a.at(-1)?.at ?? 0
  const all = a.concat(fresh)
  if ((fresh[0]?.at ?? 0) < last) all.sort((x, y) => x.at - y.at)
  if (all.length <= most) return all
  const cut = all.length - most
  const held = keep.size ? all.slice(0, cut).filter(l => keep.has(l.ref) || (l.head !== null && keep.has(l.head))) : []
  return held.length ? [...held, ...all.slice(cut)] : all.slice(cut)
}
