// One file's unified diff as the Changes tab draws it: hunks of lines, then
// rows side by side or inline, with the unchanged stretches between folded
// into "Show n unchanged lines" until one is opened.

export type Line = { kind: 'ctx' | 'add' | 'del'; o: number | null; n: number | null; text: string }
export type Hunk = { o: number; n: number; oLen: number; nLen: number; at: string; lines: Line[] }
export type Parsed = { hunks: Hunk[]; isBinary: boolean }

// A gap's key is the first new-file line it hides, the same whether the
// diff came with three lines of context or the whole file.
export type Gap = { kind: 'gap'; key: number; count: number }
export type Head = { kind: 'hunk'; text: string }
export type Side = { kind: 'ctx' | 'add' | 'del'; num: number; text: string } | null
export type SplitRow = Gap | Head | { kind: 'pair'; left: Side; right: Side }
export type InlineRow = Gap | Head | { kind: 'line'; line: Line }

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
      h.lines.push({ kind: 'add', o: null, n: n++, text: line.slice(1) })
    } else if (line.startsWith('-')) {
      h.lines.push({ kind: 'del', o: o++, n: null, text: line.slice(1) })
    } else if (line.startsWith(' ')) {
      h.lines.push({ kind: 'ctx', o: o++, n: n++, text: line.slice(1) })
    }
  }
  return { hunks, isBinary }
}

// The lines in order, with the stretches of unchanged lines folded. With
// three lines of context (full false) git has already left them out, and a
// gap stands between hunks; with the whole file as one hunk, a stretch
// longer than twice the context folds, unless it's in `open`.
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
    if (lines[i].kind !== 'ctx') {
      out.push({ kind: 'line', line: lines[i++] })
      continue
    }
    let end = i
    while (end < lines.length && lines[end].kind === 'ctx') end++
    // Context kept before the next change and after the last one.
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

// Side by side: a run of changes pairs its removed lines with its added
// ones, row by row; the shorter side is left empty.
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
    if (piece.kind !== 'line') {
      flush()
      out.push(piece)
    } else if (piece.line.kind === 'del') dels.push(piece.line)
    else if (piece.line.kind === 'add') adds.push(piece.line)
    else {
      flush()
      out.push({ kind: 'pair', left: side(piece.line, piece.line.o), right: side(piece.line, piece.line.n) })
    }
  }
  flush()
  return out
}

// What a row changes: 'del', 'add', both, or nothing.
export function changeOf(row: SplitRow | InlineRow): 'add' | 'del' | 'both' | null {
  if (row.kind === 'line') return row.line.kind === 'ctx' ? null : row.line.kind
  if (row.kind !== 'pair') return null
  const del = row.left?.kind === 'del'
  const add = row.right?.kind === 'add'
  return del && add ? 'both' : del ? 'del' : add ? 'add' : null
}

// Where each run of changed rows starts: what n and p move between.
export function changeStarts(rows: readonly (SplitRow | InlineRow)[]): number[] {
  const starts: number[] = []
  rows.forEach((r, i) => {
    if (changeOf(r) && (i === 0 || !changeOf(rows[i - 1]))) starts.push(i)
  })
  return starts
}

// The overview strip beside the diff: one mark per run of rows of one kind,
// as a share of all the rows.
export type Mark = { top: number; height: number; kind: 'add' | 'del' }
export function marksOf(rows: readonly (SplitRow | InlineRow)[]): Mark[] {
  const marks: Mark[] = []
  const total = rows.length || 1
  let i = 0
  while (i < rows.length) {
    const c = changeOf(rows[i])
    const kind = c === 'add' ? 'add' : c ? 'del' : null
    if (!kind) {
      i++
      continue
    }
    let end = i
    while (end < rows.length && (changeOf(rows[end]) === 'add' ? 'add' : changeOf(rows[end]) ? 'del' : null) === kind) end++
    marks.push({ top: i / total, height: (end - i) / total, kind })
    i = end
  }
  return marks
}

// The new-file line a note can be left on: an unchanged or added line's.
export function noteLine(row: SplitRow | InlineRow): Line | null {
  if (row.kind === 'line') return row.line.n !== null ? row.line : null
  if (row.kind === 'pair' && row.right) return { kind: row.right.kind, o: row.left?.num ?? null, n: row.right.num, text: row.right.text }
  return null
}

// What's typed into the agent's terminal: where, the line as it reads, and
// the note.
export function noteText(path: string, line: number, code: string, note: string): string {
  const shown = code.trim().replace(/`/g, "'")
  const cut = shown.length > 80 ? `${shown.slice(0, 79)}…` : shown
  return `About ${path}:${line}${cut ? ` (\`${cut}\`)` : ''}: ${note.trim()}`
}
