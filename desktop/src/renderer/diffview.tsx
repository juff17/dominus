// What the Changes tab and Approvals both draw a diff with: the files by
// folder, and one file's rows side by side or inline.

import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { say } from './api.ts'
import { type InlineRow, type Line, type Side, type SplitRow, noteLine, parseHunks } from './diffrows.ts'
import { type Coloured, type Token, colourFiles, filesOf, langOf, tokensFor } from './highlight.ts'

export type TreeFile = { path: string; old?: string; status: string; untracked?: boolean; add?: number; del?: number; binary?: boolean }

const STATUS: Record<string, [string, string]> = {
  M: ['var(--yellow)', 'Modified'],
  A: ['var(--green)', 'Added'],
  D: ['var(--red)', 'Deleted'],
  R: ['var(--blue)', 'Renamed'],
  C: ['var(--blue)', 'Copied'],
  U: ['var(--peach)', 'Conflicted'],
  T: ['var(--yellow)', 'Type changed'],
}
export const statusOf = (f: TreeFile): [string, string, string] => {
  const letter = STATUS[f.status] ? f.status : 'M'
  const [color, name] = STATUS[letter]
  return [letter, color, f.untracked ? 'Added, not yet tracked' : name]
}

// Side by side or inline, kept for the whole app.
const LAYOUT_KEY = 'dominus.changes.layout'
export type Layout = 'split' | 'inline'
export const savedLayout = (): Layout => (localStorage.getItem(LAYOUT_KEY) === 'inline' ? 'inline' : 'split')
export const saveLayout = (l: Layout) => localStorage.setItem(LAYOUT_KEY, l)
// The diff's width, at least, for side by side: each side's text gets about
// a third of it.
export const SPLIT_MIN = 640

export const splitPath = (p: string): [string, string] => {
  const i = p.lastIndexOf('/') + 1
  return [p.slice(0, i), p.slice(i)]
}

// The files grouped by folder, folders first as the tree shows them, files
// at the top of the repo last: the order j and k go through.
export type TreeRow<F extends TreeFile> = { dir: string } | { file: F; inDir: boolean }
export function treeOf<F extends TreeFile>(files: readonly F[]): TreeRow<F>[] {
  const byDir = new Map<string, F[]>()
  for (const f of files) {
    const [dir] = splitPath(f.path)
    byDir.set(dir, [...(byDir.get(dir) ?? []), f])
  }
  const dirs = [...byDir.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : a.localeCompare(b)))
  return dirs.flatMap(dir => [...(dir ? [{ dir: dir.replace(/\/$/, '') }] : []), ...(byDir.get(dir) ?? []).map(file => ({ file, inDir: Boolean(dir) }))])
}

export function DirRow({ dir }: { dir: string }) {
  return (
    <span class="cd-dir">
      <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'var(--overlay1)', strokeWidth: 2, strokeLinejoin: 'round' }}>
        <path d="M3 6.5h6l2 2h10v10H3z" />
      </svg>
      {dir}
    </span>
  )
}

// isDone: ticked Viewed, in Changes or Approvals. It's ticked and dimmed.
export function FileRow({ f, inDir, on, isDone, pick }: { f: TreeFile; inDir: boolean; on: boolean; isDone: boolean; pick: () => void }) {
  const [letter, color, statusName] = statusOf(f)
  const [, name] = splitPath(f.path)
  return (
    <button type="button" class={`cd-file ${isDone ? 'viewed' : ''}`} aria-current={on} data-file={f.path} onClick={pick} style={{ paddingLeft: inDir ? 26 : 8 }} title={f.old ? `${f.old} → ${f.path}` : f.path}>
      <span class="ellipsis grow" style={{ textDecoration: letter === 'D' ? 'line-through' : 'none' }}>
        {isDone ? '✓ ' : ''}
        {name}
      </span>
      {f.binary ? (
        <span class="sub">bin</span>
      ) : (
        <>
          <span style={{ color: 'var(--green)' }}>+{f.add ?? 0}</span>
          <span style={{ color: f.del ? 'var(--red)' : 'var(--surface2)' }}>−{f.del ?? 0}</span>
        </>
      )}
      <span class="st" style={{ color }} title={statusName}>
        {letter}
      </span>
    </button>
  )
}

// Ticks every file Viewed at once, or takes every tick off. Half ticked
// while only some are, and a click on it then ticks the rest.
export function AllViewed({ done, total, set }: { done: number; total: number; set: (on: boolean) => void }) {
  const box = useRef<HTMLInputElement>(null)
  const isAll = total > 0 && done >= total
  const isSome = done > 0 && !isAll
  useEffect(() => {
    if (box.current) box.current.indeterminate = isSome
  }, [isSome])
  return (
    <label class="cd-check" title={isAll ? 'Untick every file' : 'Tick every file Viewed'}>
      <input ref={box} type="checkbox" checked={isAll} disabled={!total} onChange={e => set((e.target as HTMLInputElement).checked)} />
      All viewed
    </label>
  )
}

type Row = SplitRow | InlineRow

// A file's rows. cur: the row n and p are on. onGap: open a folded stretch;
// without it the stretch only says how long it is. plus: what sits on a
// line to leave a note on it. after: what goes under a row (a note's form).
// A line's code, in its language's colours when it has them.
const code = (text: string, toks: Token[] | null) => (toks ? toks.map(([t, cls], i) => (cls ? <span key={i} class={cls}>{t}</span> : t)) : text)

// colours: the old and new files' lines as tokens (highlight.ts), when the
// file has been coloured; a line takes its own side's.
export function DiffRows({ rows, colours, cur = -1, onGap, plus, after }: { rows: readonly Row[]; colours?: { old?: Coloured; new?: Coloured } | null; cur?: number; onGap?: (key: number) => void; plus?: (l: Line | null) => ComponentChildren; after?: (r: Row) => ComponentChildren }) {
  const sideOf = (s: Side, r: Row, right: boolean) =>
    s ? (
      <div class={`cd-side ${s.kind === 'del' ? 'cd-del' : s.kind === 'add' ? 'cd-add' : ''}`}>
        <span class="cd-n">{s.num}</span>
        <span class="cd-sign">{s.kind === 'del' ? '−' : s.kind === 'add' ? '+' : ''}</span>
        <span class="cd-t">{code(s.text, tokensFor(s.kind === 'del' || !right ? colours?.old : colours?.new, s.num, s.text))}</span>
        {right && plus?.(noteLine(r))}
      </div>
    ) : (
      <div class="cd-side cd-fill" />
    )
  return (
    <>
      {rows.map((r, i) => {
        const key = `${r.kind}:${i}`
        if (r.kind === 'hunk')
          return (
            <div key={key} class="cd-hunk" data-row={i}>
              {r.text}
            </div>
          )
        if (r.kind === 'gap') {
          const text = `⋯ ${onGap ? 'Show ' : ''}${r.count} unchanged ${r.count === 1 ? 'line' : 'lines'}`
          return onGap ? (
            <button key={key} type="button" class="cd-gap" data-row={i} onClick={() => onGap(r.key)}>
              {text}
            </button>
          ) : (
            <div key={key} class="cd-gap" data-row={i}>
              {text}
            </div>
          )
        }
        const curCls = i === cur ? 'cd-cur' : ''
        const row =
          r.kind === 'pair' ? (
            <div class={`cd-pair ${curCls}`} data-row={i}>
              {sideOf(r.left, r, false)}
              {sideOf(r.right, r, true)}
            </div>
          ) : (
            <div class={`cd-line ${r.line.kind === 'del' ? 'cd-del' : r.line.kind === 'add' ? 'cd-add' : ''} ${curCls}`} data-row={i}>
              <span class="cd-n">{r.line.o ?? ''}</span>
              <span class="cd-n">{r.line.n ?? ''}</span>
              <span class="cd-sign" style={{ width: 16 }}>
                {r.line.kind === 'del' ? '−' : r.line.kind === 'add' ? '+' : ''}
              </span>
              <span class="cd-t">{code(r.line.text, r.line.kind === 'del' ? tokensFor(colours?.old, r.line.o, r.line.text) : tokensFor(colours?.new, r.line.n, r.line.text))}</span>
              {plus?.(noteLine(r))}
            </div>
          )
        return (
          <div key={key}>
            {row}
            {after?.(r)}
          </div>
        )
      })}
    </>
  )
}

export function LayoutSeg({ layout, narrow, setLayout }: { layout: Layout; narrow: boolean; setLayout: (l: Layout) => void }) {
  return (
    <div class="box" role="radiogroup" aria-label="Diff layout">
      {(['split', 'inline'] as const).map(l => (
        // biome-ignore lint/a11y/useSemanticElements: a segmented control, as Seg in ui.tsx
        <button type="button" key={l} class="seg" role="radio" aria-checked={layout === l} disabled={narrow && l === 'split'} title={narrow && l === 'split' ? 'Too narrow here: shown inline until the window is wider' : undefined} onClick={() => setLayout(l)}>
          {l === 'split' ? 'Side by side' : 'Inline'}
        </button>
      ))}
    </div>
  )
}

// Said once: a highlighter that won't load fails every file alike.
let saidColourFail = false

export type Colours = { old?: Coloured; new?: Coloured }

// A file's code in its language's colours, as DiffRows takes them. They come
// from the old and new files whole (a line deep in a comment is coloured as
// one), read from its whole-file diff (`full=true`). `read` names what that
// diff is of (the file, and what it's against): colours of another read
// never show.
export function useColours(path: string | null, wholeText: string | undefined, read: string): Colours | null {
  const [colours, setColours] = useState<(Colours & { read: string }) | null>(null)
  useEffect(() => {
    if (wholeText === undefined || !path) return
    const files = filesOf(parseHunks(wholeText))
    const lang = langOf(path, files.new.split('\n', 1)[0] || files.old.split('\n', 1)[0])
    if (!lang) {
      setColours({ read })
      return
    }
    let gone = false
    colourFiles(lang, [files.old, files.new]).then(
      ([o, n]) => !gone && setColours({ read, old: o, new: n }),
      (err: Error) => {
        if (gone) return
        setColours({ read })
        if (!saidColourFail) say({ isOk: false, message: `Couldn't colour the code, so it shows plain: ${err.message}` })
        saidColourFail = true
      },
    )
    return () => {
      gone = true
    }
  }, [wholeText, read])
  return colours?.read === read ? colours : null
}
