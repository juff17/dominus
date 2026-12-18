export const LineKind = { Ctx: 'ctx', Add: 'add', Del: 'del' } as const
export type LineKind = (typeof LineKind)[keyof typeof LineKind]
export type Line = { kind: LineKind; o: number | null; n: number | null; text: string }
export type Hunk = { o: number; n: number; oLen: number; nLen: number; at: string; lines: Line[] }
export type Parsed = { hunks: Hunk[]; isBinary: boolean }

export const RowKind = { Gap: 'gap', Hunk: 'hunk', Fold: 'fold', Pair: 'pair', Line: 'line' } as const
export type RowKind = (typeof RowKind)[keyof typeof RowKind]
export type Gap = { kind: typeof RowKind.Gap; key: number; count: number }
export type Head = { kind: typeof RowKind.Hunk; text: string }
export type Side = { kind: LineKind; num: number; text: string } | null
type Fold = { kind: typeof RowKind.Fold; key: number; count: number; why: string }
export type SplitRow = Gap | Head | Fold | { kind: typeof RowKind.Pair; left: Side; right: Side }
export type InlineRow = Gap | Head | Fold | { kind: typeof RowKind.Line; line: Line }

const CONTEXT = 3

export function parseHunks(text: string): Parsed {
  const hunks: Hunk[] = []
  let isBinary = false
  let h: Hunk | null = null
  let o = 0
  let n = 0
  for (const line of text.split('\n')) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(line)
    if (m) {
      h = { o: Number(m[1]), n: Number(m[3]), oLen: m[2] === undefined ? 1 : Number(m[2]), nLen: m[4] === undefined ? 1 : Number(m[4]), at: m[5] ?? '', lines: [] }
      hunks.push(h)
      o = h.o
      n = h.n
    } else if (line.startsWith('diff --git ')) {
      h = null
    } else if (!h) {
      if (line.startsWith('Binary files ')) isBinary = true
    } else if (line.startsWith('+')) {
      h.lines.push({ kind: LineKind.Add, o: null, n: n++, text: line.slice(1) })
    } else if (line.startsWith('-')) {
      h.lines.push({ kind: LineKind.Del, o: o++, n: null, text: line.slice(1) })
    } else if (line.startsWith(' ')) {
      h.lines.push({ kind: LineKind.Ctx, o: o++, n: n++, text: line.slice(1) })
    }
  }
  return { hunks, isBinary }
}

type Piece = Gap | Head | { kind: 'line'; line: Line }
function pieces(p: Parsed, full: boolean, open: ReadonlySet<number>): Piece[] {
  const out: Piece[] = []
  if (!full) {
    p.hunks.forEach((h, i) => {
      const prev = p.hunks[i - 1]
      const gap = prev ? h.o - (prev.o + prev.oLen) : h.o - 1
      if (gap > 0) out.push({ kind: 'gap', key: prev ? prev.n + prev.nLen : 1, count: gap })
      out.push({ kind: 'hunk', text: `@@ -${h.o},${h.oLen} +${h.n},${h.nLen} @@${h.at ? ` ${h.at}` : ''}` })
      for (const line of h.lines) out.push({ kind: 'line', line })
    })
    return out
  }
  const lines = p.hunks.flatMap(h => h.lines)
  let i = 0
  while (i < lines.length) {
    if (lines[i].kind !== LineKind.Ctx) {
      out.push({ kind: 'line', line: lines[i++] })
      continue
    }
    let end = i
    while (end < lines.length && lines[end].kind === LineKind.Ctx) end++
    const keepHead = i === 0 ? 0 : CONTEXT
    const keepTail = end === lines.length ? 0 : CONTEXT
    const hidden = end - i - keepHead - keepTail
    const key = lines[i + keepHead]?.n ?? 0
    if (hidden > 0 && !open.has(key)) {
      for (let k = i; k < i + keepHead; k++) out.push({ kind: 'line', line: lines[k] })
      out.push({ kind: 'gap', key, count: hidden })
      for (let k = end - keepTail; k < end; k++) out.push({ kind: 'line', line: lines[k] })
    } else {
      for (let k = i; k < end; k++) out.push({ kind: 'line', line: lines[k] })
    }
    i = end
  }
  return out
}

export function inlineRows(p: Parsed, full = false, open: ReadonlySet<number> = new Set()): InlineRow[] {
  return pieces(p, full, open)
}

export function splitRows(p: Parsed, full = false, open: ReadonlySet<number> = new Set()): SplitRow[] {
  const out: SplitRow[] = []
  let dels: Line[] = []
  let adds: Line[] = []
  const side = (l: Line | undefined, num: number | null): Side => (l && num !== null ? { kind: l.kind, num, text: l.text } : null)
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++) out.push({ kind: 'pair', left: side(dels[i], dels[i]?.o ?? null), right: side(adds[i], adds[i]?.n ?? null) })
    dels = []
    adds = []
  }
  for (const piece of pieces(p, full, open)) {
    if (piece.kind !== RowKind.Line) {
      flush()
      out.push(piece)
    } else if (piece.line.kind === LineKind.Del) dels.push(piece.line)
    else if (piece.line.kind === LineKind.Add) adds.push(piece.line)
    else {
      flush()
      out.push({ kind: 'pair', left: side(piece.line, piece.line.o), right: side(piece.line, piece.line.n) })
    }
  }
  flush()
  return out
}

const Change = { Add: 'add', Del: 'del', Both: 'both' } as const
type Change = (typeof Change)[keyof typeof Change]
export function changeOf(row: SplitRow | InlineRow): Change | null {
  if (row.kind === RowKind.Line) return row.line.kind === LineKind.Ctx ? null : row.line.kind
  if (row.kind !== RowKind.Pair) return null
  const del = row.left?.kind === LineKind.Del
  const add = row.right?.kind === LineKind.Add
  return del && add ? Change.Both : del ? Change.Del : add ? Change.Add : null
}

export function changeStarts(rows: readonly (SplitRow | InlineRow)[]): number[] {
  const starts: number[] = []
  rows.forEach((r, i) => {
    if (changeOf(r) && (i === 0 || !changeOf(rows[i - 1]))) starts.push(i)
  })
  return starts
}

export type Mark = { top: number; height: number; kind: 'add' | 'del' }
export function marksOf(rows: readonly (SplitRow | InlineRow)[]): Mark[] {
  const marks: Mark[] = []
  const total = rows.length || 1
  let i = 0
  while (i < rows.length) {
    const c = changeOf(rows[i])
    const kind = c === Change.Add ? 'add' : c ? 'del' : null
    if (!kind) {
      i++
      continue
    }
    let end = i
    while (end < rows.length && (changeOf(rows[end]) === Change.Add ? 'add' : changeOf(rows[end]) ? 'del' : null) === kind) end++
    marks.push({ top: i / total, height: (end - i) / total, kind })
    i = end
  }
  return marks
}

export function noteLine(row: SplitRow | InlineRow): Line | null {
  if (row.kind === RowKind.Line) return row.line.n !== null ? row.line : null
  if (row.kind === RowKind.Pair && row.right) return { kind: row.right.kind, o: row.left?.num ?? null, n: row.right.num, text: row.right.text }
  return null
}

export function noteText(path: string, line: number, code: string, note: string): string {
  const shown = code.trim().replace(/`/g, "'")
  const cut = shown.length > 80 ? `${shown.slice(0, 79)}…` : shown
  return `About ${path}:${line}${cut ? ` (\`${cut}\`)` : ''}: ${note.trim()}`
}
