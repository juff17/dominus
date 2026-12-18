import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { say } from './api.ts'
import { type InlineRow, type Line, LineKind, RowKind, type Side, type SplitRow, noteLine, parseHunks } from './diffrows.ts'
import { type Colored, type Token, colorFiles, filesOf, langOf, tokensFor } from './highlight.ts'

export type TreeFile = { path: string; old?: string; status: string; untracked?: boolean; add?: number; del?: number; binary?: boolean }

export function useBarHeight() {
  const [bar, setBar] = useState<HTMLElement | null>(null)
  const [height, setHeight] = useState(0)
  useEffect(() => {
    if (!bar) return
    const ro = new ResizeObserver(() => setHeight(bar.offsetHeight))
    ro.observe(bar)
    return () => ro.disconnect()
  }, [bar])
  return [setBar, height] as const
}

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

const LAYOUT_KEY = 'dominus.changes.layout'
export const Layout = { Split: 'split', Inline: 'inline' } as const
export type Layout = (typeof Layout)[keyof typeof Layout]
export const savedLayout = (): Layout => (localStorage.getItem(LAYOUT_KEY) === 'inline' ? Layout.Inline : Layout.Split)
export const saveLayout = (l: Layout) => localStorage.setItem(LAYOUT_KEY, l)
export const SPLIT_MIN = 640

export const splitPath = (p: string): [string, string] => {
  const i = p.lastIndexOf('/') + 1
  return [p.slice(0, i), p.slice(i)]
}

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

export function DirRow({ dir, isShut, toggle }: { dir: string; isShut: boolean; toggle: () => void }) {
  return (
    <button type="button" class="cd-dir" aria-expanded={!isShut} title={dir} onClick={toggle}>
      <span class="sub" style={{ width: 10 }}>
        {isShut ? '▸' : '▾'}
      </span>
      <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" style={{ flexShrink: 0, fill: 'none', stroke: 'var(--overlay1)', strokeWidth: 2, strokeLinejoin: 'round' }}>
        <path d="M3 6.5h6l2 2h10v10H3z" />
      </svg>
      <span class="ellipsis">{dir}</span>
    </button>
  )
}

export function FileRow({ f, inDir, on, isDone, pick, extra }: { f: TreeFile; inDir: boolean; on: boolean; isDone: boolean; pick: () => void; extra?: ComponentChildren }) {
  const [letter, color, statusName] = statusOf(f)
  const [, name] = splitPath(f.path)
  return (
    <button type="button" class={`cd-file ${isDone ? 'viewed' : ''}`} aria-current={on} data-file={f.path} onClick={pick} style={{ paddingLeft: inDir ? 26 : 8 }} title={f.old ? `${f.old} → ${f.path}` : f.path}>
      <span class="ellipsis grow" style={{ textDecoration: letter === 'D' ? 'line-through' : 'none' }}>
        {isDone ? '✓ ' : ''}
        {name}
      </span>
      {extra}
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

const code = (text: string, toks: Token[] | null) => (toks ? toks.map(([t, cls], i) => (cls ? <span key={i} class={cls}>{t}</span> : t)) : text)

export type RowMarks = { cls: (i: number) => string; before: (i: number) => ComponentChildren; onFold: (key: number) => void }

export function DiffRows({ rows, colors, cur = -1, onGap, plus, after, marks }: { rows: readonly Row[]; colors?: { old?: Colored; new?: Colored } | null; cur?: number; onGap?: (key: number) => void; plus?: (l: Line | null) => ComponentChildren; after?: (r: Row) => ComponentChildren; marks?: RowMarks }) {
  const sideOf = (s: Side, r: Row, right: boolean) =>
    s ? (
      <div class={`cd-side ${s.kind === LineKind.Del ? 'cd-del' : s.kind === LineKind.Add ? 'cd-add' : ''}`}>
        <span class="cd-n">{s.num}</span>
        <span class="cd-sign">{s.kind === LineKind.Del ? '−' : s.kind === LineKind.Add ? '+' : ''}</span>
        <span class="cd-t">{code(s.text, tokensFor(s.kind === LineKind.Del || !right ? colors?.old : colors?.new, s.num, s.text))}</span>
        {right && plus?.(noteLine(r))}
      </div>
    ) : (
      <div class="cd-side cd-fill" />
    )
  return (
    <>
      {rows.map((r, i) => {
        const key = `${r.kind}:${i}`
        const before = marks?.before(i)
        const withBefore = (el: ComponentChildren) =>
          before ? (
            <div key={key}>
              {before}
              {el}
            </div>
          ) : (
            el
          )
        if (r.kind === RowKind.Hunk)
          return withBefore(
            <div key={key} class="cd-hunk" data-row={i}>
              {r.text}
            </div>,
          )
        if (r.kind === RowKind.Fold)
          return withBefore(
            <button key={key} type="button" class="cd-fold" data-row={i} onClick={() => marks?.onFold(r.key)}>
              <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 9l4-4 4 4M8 15l4 4 4-4" />
              </svg>
              <b>Set apart</b>
              <span class="ellipsis grow">
                {r.why} · {r.count} {r.count === 1 ? 'line' : 'lines'}
              </span>
              <span class="cd-fold-show">Show</span>
            </button>,
          )
        if (r.kind === RowKind.Gap) {
          const text = `⋯ ${onGap ? 'Show ' : ''}${r.count} unchanged ${r.count === 1 ? 'line' : 'lines'}`
          return withBefore(
            onGap ? (
              <button key={key} type="button" class="cd-gap" data-row={i} onClick={() => onGap(r.key)}>
                {text}
              </button>
            ) : (
              <div key={key} class="cd-gap" data-row={i}>
                {text}
              </div>
            ),
          )
        }
        const curCls = `${i === cur ? 'cd-cur' : ''} ${marks?.cls(i) ?? ''}`
        const row =
          r.kind === RowKind.Pair ? (
            <div class={`cd-pair ${curCls}`} data-row={i}>
              {sideOf(r.left, r, false)}
              {sideOf(r.right, r, true)}
            </div>
          ) : (
            <div class={`cd-line ${r.line.kind === LineKind.Del ? 'cd-del' : r.line.kind === LineKind.Add ? 'cd-add' : ''} ${curCls}`} data-row={i}>
              <span class="cd-n">{r.line.o ?? ''}</span>
              <span class="cd-n">{r.line.n ?? ''}</span>
              <span class="cd-sign" style={{ width: 16 }}>
                {r.line.kind === LineKind.Del ? '−' : r.line.kind === LineKind.Add ? '+' : ''}
              </span>
              <span class="cd-t">{code(r.line.text, r.line.kind === LineKind.Del ? tokensFor(colors?.old, r.line.o, r.line.text) : tokensFor(colors?.new, r.line.n, r.line.text))}</span>
              {plus?.(noteLine(r))}
            </div>
          )
        return (
          <div key={key}>
            {before}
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
        <button type="button" key={l} class="seg" role="radio" aria-checked={layout === l} disabled={narrow && l === Layout.Split} title={narrow && l === Layout.Split ? 'Too narrow here: shown inline until the window is wider' : undefined} onClick={() => setLayout(l)}>
          {l === Layout.Split ? 'Side by side' : 'Inline'}
        </button>
      ))}
    </div>
  )
}

let saidColorFail = false

export type Colors = { old?: Colored; new?: Colored }

export function useColors(path: string | null, wholeText: string | undefined, read: string): Colors | null {
  const [colors, setColors] = useState<(Colors & { read: string }) | null>(null)
  useEffect(() => {
    if (wholeText === undefined || !path) return
    const files = filesOf(parseHunks(wholeText))
    const lang = langOf(path, files.new.split('\n', 1)[0] || files.old.split('\n', 1)[0])
    if (!lang) {
      setColors({ read })
      return
    }
    let gone = false
    colorFiles(lang, [files.old, files.new]).then(
      ([o, n]) => !gone && setColors({ read, old: o, new: n }),
      (err: Error) => {
        if (gone) return
        setColors({ read })
        if (!saidColorFail) say({ isOk: false, message: `Couldn't color the code, so it shows plain: ${err.message}` })
        saidColorFail = true
      },
    )
    return () => {
      gone = true
    }
  }, [wholeText, read])
  return colors?.read === read ? colors : null
}
