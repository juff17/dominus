import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { currentNav, say, useApi } from './api.ts'
import { type InlineRow, type Line, type SplitRow, changeStarts, inlineRows, noteLine, parseHunks, splitRows } from './diffrows.ts'
import { AllViewed, DiffRows, DirRow, FileRow, type Layout, LayoutSeg, SPLIT_MIN, type TreeFile, saveLayout, savedLayout, splitPath, statusOf, treeOf, useColors } from './diffview.tsx'
import { type FileReview, type FlagStop, type Review, flagStops, markRows, scrollToFlag, splitApart, wholeApart } from './flags.ts'
import { ApartHead, FileFlagChips, FlagCount, FlagNote, ReviewBar, useFlagMarks, useFolds } from './flagview.tsx'

export type ViewerFile = TreeFile & { review?: FileReview }
export type DiffSource = { key: string; url: (path: string, full: boolean) => string; deps: readonly unknown[] }
type Row = SplitRow | InlineRow
type Read = { diff: string; isCut: boolean }
type Spot = { path: string; row: number }
export type LineTools = { plus: (path: string, l: Line | null) => ComponentChildren; after: (path: string, r: Row) => ComponentChildren }

type Options<F extends ViewerFile> = {
  files: readonly F[]
  source: DiffSource
  isViewed: (f: F) => boolean
  setViewed: (paths: string[], on: boolean) => void
  marks: { of: string; reload: () => void }
  scroller: HTMLElement | null
  review?: Review
  isActive: boolean
  barH?: number
}

const TREE_KEY = 'dominus.changes.tree'
const typing = (e: KeyboardEvent): boolean => Boolean((e.target as HTMLElement | null)?.closest('input:not([type=checkbox]), textarea, select, [contenteditable], .xterm'))
const fileEl = (root: HTMLElement | null, path: string) => root?.querySelector<HTMLElement>(`[data-diff-file="${CSS.escape(path)}"]`) ?? null
const without = (s: ReadonlySet<string>, drop: readonly string[]) => new Set([...s].filter(p => !drop.includes(p)))

export function useChangesViewer<F extends ViewerFile>(o: Options<F>) {
  const { source, scroller } = o
  const { files, markFlag } = useFlagMarks(o.files, o.marks.of, o.marks.reload)
  const groups = useMemo(() => splitApart(files), [files])
  const tree = useMemo(() => treeOf(groups.main), [groups])
  const order = useMemo(() => [...tree.flatMap(r => ('file' in r ? [r.file] : [])), ...groups.apart], [tree, groups])
  const stops = useMemo(() => flagStops(order), [order])

  const [layout, setLayoutState] = useState<Layout>(savedLayout)
  const setLayout = (l: Layout) => {
    saveLayout(l)
    setLayoutState(l)
  }
  const [box, setBox] = useState<HTMLElement | null>(null)
  const [isNarrow, setNarrow] = useState(false)
  useEffect(() => {
    if (!box) return
    const ro = new ResizeObserver(() => setNarrow(box.clientWidth > 0 && box.clientWidth < SPLIT_MIN))
    ro.observe(box)
    return () => ro.disconnect()
  }, [box])

  const [isTreeShown, setTreeShownState] = useState(() => localStorage.getItem(TREE_KEY) !== 'hidden')
  const setTreeShown = (on: boolean) => {
    localStorage.setItem(TREE_KEY, on ? 'shown' : 'hidden')
    setTreeShownState(on)
  }
  const [dirsShut, setDirsShut] = useState<ReadonlySet<string>>(new Set())
  const toggleDir = (dir: string) => setDirsShut(s => (s.has(dir) ? without(s, [dir]) : new Set([...s, dir])))

  const [shut, setShut] = useState<ReadonlySet<string>>(new Set())
  const seen = useRef({ key: '', viewed: new Map<string, boolean>() })
  const viewedSig = order.map(f => `${o.isViewed(f) ? 1 : 0}${f.path}`).join('\0')
  useEffect(() => {
    const isFresh = seen.current.key !== source.key
    if (isFresh) seen.current = { key: source.key, viewed: new Map() }
    const was = seen.current.viewed
    const add: string[] = []
    const drop: string[] = []
    for (const f of order) {
      const now = o.isViewed(f)
      const before = was.get(f.path)
      was.set(f.path, now)
      if (before === undefined) {
        if (now || wholeApart(f.review)) add.push(f.path)
      } else if (before !== now) (now ? add : drop).push(f.path)
    }
    if (isFresh) setShut(new Set(add))
    else if (add.length || drop.length) setShut(s => without(new Set([...s, ...add]), drop))
  }, [source.key, viewedSig])
  const toggleShut = (path: string) => setShut(s => (s.has(path) ? without(s, [path]) : new Set([...s, path])))

  const [at, setAt] = useState<string | null>(null)
  const bar = useRef(0)
  bar.current = o.barH ?? 0
  const pinned = useRef<string | null>(null)
  useEffect(() => {
    if (!scroller) return
    let frame = 0
    const spy = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (pinned.current) return setAt(pinned.current)
        const top = scroller.getBoundingClientRect().top
        let found: string | null = null
        for (const el of scroller.querySelectorAll<HTMLElement>('[data-diff-file]')) {
          if (found !== null && el.getBoundingClientRect().top - top > 40 + bar.current) break
          found = el.dataset.diffFile ?? null
        }
        setAt(found)
      })
    }
    const unpin = () => {
      pinned.current = null
    }
    spy()
    scroller.addEventListener('scroll', spy, { passive: true })
    for (const t of ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const) scroller.addEventListener(t, unpin, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', spy)
      for (const t of ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const) scroller.removeEventListener(t, unpin)
    }
  }, [scroller, order])

  const [cur, setCur] = useState<Spot | null>(null)
  const starts = useRef(new Map<string, number[]>())
  const want = useRef<{ path: string; land: 'first' | 'last' } | null>(null)
  const pin = (path: string) => {
    pinned.current = path
    setAt(path)
  }
  const jump = (path: string, then?: () => void) => {
    setShut(s => without(s, [path]))
    setCur(null)
    pin(path)
    requestAnimationFrame(() => {
      fileEl(scroller, path)?.scrollIntoView({ block: 'start' })
      then?.()
    })
  }
  const goRow = (s: Spot) => {
    setCur(s)
    pin(s.path)
    fileEl(scroller, s.path)?.querySelector(`[data-row="${s.row}"]`)?.scrollIntoView({ block: 'center' })
  }
  const setStarts = (path: string, rows: number[] | null) => {
    if (rows) starts.current.set(path, rows)
    else starts.current.delete(path)
  }
  const land = (path: string, rows: readonly number[]) => {
    if (want.current?.path !== path || !rows.length) return
    const row = want.current.land === 'first' ? rows[0] : rows[rows.length - 1]
    want.current = null
    goRow({ path, row })
  }
  const here = () => at ?? cur?.path ?? order[0]?.path ?? null
  const step = (dir: 1 | -1) => {
    const path = here()
    const i = order.findIndex(f => f.path === path)
    if (!path || i < 0) return
    const own = starts.current.get(path) ?? []
    const k = cur?.path === path ? own.indexOf(cur.row) + dir : dir === 1 ? 0 : own.length - 1
    if (k >= 0 && k < own.length) return goRow({ path, row: own[k] })
    for (let j = i + dir; j >= 0 && j < order.length; j += dir) {
      const next = order[j].path
      if (shut.has(next)) continue
      const rows = starts.current.get(next)
      if (rows === undefined) {
        want.current = { path: next, land: dir === 1 ? 'first' : 'last' }
        return jump(next)
      }
      if (rows.length) return goRow({ path: next, row: dir === 1 ? rows[0] : rows[rows.length - 1] })
    }
  }
  const stepFile = (dir: 1 | -1) => {
    const i = order.findIndex(f => f.path === here())
    const next = order[i + dir]
    if (next) jump(next.path)
  }
  const [flagAt, setFlagAt] = useState(-1)
  const stepFlag = (dir: 1 | -1) => {
    if (!stops.length) return
    const k = flagAt < 0 ? (dir === 1 ? 0 : stops.length - 1) : (flagAt + dir + stops.length) % stops.length
    setFlagAt(k)
    jump(stops[k].path, () => scrollToFlag(() => scroller, stops[k].flag.id))
  }

  const keys = useRef({ step, stepFile, stepFlag })
  keys.current = { step, stepFile, stepFlag }
  useEffect(() => {
    if (!o.isActive) return
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e) || currentNav().dialog || document.querySelector('.scrim')) return
      const k = e.key.toLowerCase()
      const go = e.key === 'f' ? () => keys.current.stepFlag(1) : e.key === 'F' ? () => keys.current.stepFlag(-1) : k === 'n' ? () => keys.current.step(1) : k === 'p' ? () => keys.current.step(-1) : k === 'j' ? () => keys.current.stepFile(1) : k === 'k' ? () => keys.current.stepFile(-1) : null
      if (!go) return
      e.preventDefault()
      go()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [o.isActive])

  const markViewed = (path: string, on: boolean) => {
    o.setViewed([path], on)
    if (!on) return
    requestAnimationFrame(() => {
      const el = fileEl(scroller, path)
      if (el && scroller && el.getBoundingClientRect().top < scroller.getBoundingClientRect().top + bar.current) el.scrollIntoView({ block: 'start' })
    })
  }
  const markAll = (on: boolean) => {
    const paths = order.filter(f => o.isViewed(f) !== on).map(f => f.path)
    if (paths.length) o.setViewed(paths, on)
  }

  return { o, groups, tree, order, stops, layout: isNarrow ? ('inline' as const) : layout, savedLayout: layout, setLayout, isNarrow, setBox, isTreeShown, setTreeShown, dirsShut, toggleDir, shut, setShut, toggleShut, at, jump, cur, setStarts, land, step, flagAt, stepFlag, markFlag, markViewed, markAll }
}

export type Viewer<F extends ViewerFile> = ReturnType<typeof useChangesViewer<F>>

function TreeIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinejoin: 'round' }}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </svg>
  )
}

export function FileTree<F extends ViewerFile>({ v }: { v: Viewer<F> }) {
  if (!v.isTreeShown)
    return (
      <div class="cd-rail">
        <button type="button" class="cd-tree-btn" aria-label="Show file tree" aria-expanded={false} title="Show file tree" onClick={() => v.setTreeShown(true)}>
          <TreeIcon />
        </button>
      </div>
    )
  let dir = ''
  const row = (f: F, inDir: boolean) => <FileRow key={f.path} f={f} inDir={inDir} on={f.path === v.at} isDone={v.o.isViewed(f)} pick={() => v.jump(f.path)} extra={<FlagCount review={f.review} />} />
  return (
    <nav class="cd-files" aria-label="Changed files">
      <div class="cd-tree-head">
        <span class="grow">Files</span>
        <button type="button" class="cd-tree-btn" aria-label="Hide file tree" aria-expanded={true} title="Hide file tree" onClick={() => v.setTreeShown(false)}>
          <TreeIcon />
        </button>
      </div>
      {v.tree.map(r => {
        if ('dir' in r) {
          dir = r.dir
          return <DirRow key={`d:${r.dir}`} dir={r.dir} isShut={v.dirsShut.has(r.dir)} toggle={() => v.toggleDir(r.dir)} />
        }
        return r.inDir && v.dirsShut.has(dir) ? null : row(r.file, r.inDir)
      })}
      {v.groups.apart.length > 0 && <ApartHead count={v.groups.apart.length} />}
      {v.groups.apart.map(f => row(f, false))}
      {v.o.isActive && <span class="cd-keys">n p next change · {v.stops.length ? 'f F next flag · ' : ''}j k next file</span>}
    </nav>
  )
}

export function DiffTools<F extends ViewerFile>({ v, children }: { v: Viewer<F>; children?: ComponentChildren }) {
  const files = v.order
  const n = files.length
  return (
    <>
      {children}
      <span class="sub" style={{ fontSize: 12 }}>
        {n} {n === 1 ? 'file' : 'files'} · <b class="mono" style={{ color: 'var(--green)' }}>+{files.reduce((s, f) => s + (f.add ?? 0), 0)}</b> <b class="mono" style={{ color: 'var(--red)' }}>−{files.reduce((s, f) => s + (f.del ?? 0), 0)}</b>
      </span>
      {v.o.review !== undefined && <ReviewBar review={v.o.review ?? null} files={files} stops={v.stops} at={v.flagAt} step={v.stepFlag} />}
      <span class="grow" />
      <AllViewed done={files.filter(v.o.isViewed).length} total={n} set={v.markAll} />
      {n > 1 && (
        <button type="button" class="b b-line" onClick={() => v.setShut(v.shut.size ? new Set() : new Set(files.map(f => f.path)))}>
          {v.shut.size ? 'Expand all' : 'Collapse all'}
        </button>
      )}
      <LayoutSeg layout={v.savedLayout} narrow={v.isNarrow} setLayout={v.setLayout} />
      <button type="button" class="b b-line" aria-label="Previous change" title="Previous change (p)" onClick={() => v.step(-1)}>
        ↑
      </button>
      <button type="button" class="b b-line" aria-label="Next change" title="Next change (n)" onClick={() => v.step(1)}>
        ↓
      </button>
    </>
  )
}

export function FileList<F extends ViewerFile>({ v, line, actions }: { v: Viewer<F>; line?: LineTools; actions?: (f: F, lineAt: () => number) => ComponentChildren }) {
  return (
    <>
      {v.order.map(f => (
        <FileView key={`${v.o.source.key}:${f.path}`} v={v} f={f} line={line} actions={actions} />
      ))}
    </>
  )
}

function FileView<F extends ViewerFile>({ v, f, line, actions }: { v: Viewer<F>; f: F; line?: LineTools; actions?: (f: F, lineAt: () => number) => ComponentChildren }) {
  const { source, scroller } = v.o
  const box = useRef<HTMLElement>(null)
  const [isNear, setNear] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el || !scroller || isNear) return
    const io = new IntersectionObserver(es => es.some(e => e.isIntersecting) && setNear(true), { root: scroller, rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [scroller, isNear])
  const isShut = v.shut.has(f.path)
  const [opens, setOpens] = useState<ReadonlySet<number> | null>(null)
  const [isTooBig, setTooBig] = useState(false)
  const url = isNear && !isShut && v.o.isActive ? source.url(f.path, Boolean(opens)) : null
  const d = useApi<Read>(url, [...source.deps])
  const last = useRef<{ data: Read; isFull: boolean } | null>(null)
  if (d.data) last.current = { data: d.data, isFull: Boolean(opens) }
  const shown = last.current
  useEffect(() => {
    if (!opens || !d.data?.isCut) return
    setTooBig(true)
    setOpens(null)
    say({ isOk: false, message: `${splitPath(f.path)[1]} is too big to show whole: its unchanged lines stay folded` })
  }, [d.data])
  const whole = useApi<Read>(url && !opens && !f.binary ? source.url(f.path, true) : null, [...source.deps])
  const colors = useColors(f.path, opens ? d.data?.diff : whole.data?.diff, `${source.key}:${f.path}`)
  const parsed = useMemo(() => parseHunks(shown?.data.diff ?? ''), [shown?.data.diff])
  const isFull = Boolean(shown?.isFull)
  const rawRows: Row[] = useMemo(() => (v.layout === 'split' ? splitRows(parsed, isFull, opens ?? undefined) : inlineRows(parsed, isFull, opens ?? undefined)), [parsed, v.layout, isFull, opens])
  const [folds, openFold] = useFolds()
  const marked = useMemo(() => markRows(rawRows, f.review, folds), [rawRows, f.review, folds])
  const starts = useMemo(() => changeStarts(marked.rows), [marked.rows])
  const isRead = shown !== null
  useEffect(() => {
    if (!isRead || isShut) return
    v.setStarts(f.path, starts)
    return () => v.setStarts(f.path, null)
  }, [isRead, isShut, starts])
  useLayoutEffect(() => {
    if (isRead && !isShut) v.land(f.path, starts)
  }, [isRead, isShut, starts])
  const cur = v.cur?.path === f.path ? v.cur.row : -1
  const lineAt = (): number => {
    for (let k = cur >= 0 ? cur : (starts[0] ?? 0); k < marked.rows.length; k++) {
      const l = noteLine(marked.rows[k])
      if (l?.n) return l.n
    }
    return 1
  }
  const openGap = (key: number) => {
    if (isTooBig) return say({ isOk: false, message: `${splitPath(f.path)[1]} is too big to show whole: its unchanged lines stay folded` })
    setOpens(o => new Set([...(o ?? []), key]))
  }
  const stops: readonly FlagStop[] = v.stops
  const [dir, name] = splitPath(f.path)
  const [, color, statusName] = statusOf(f)
  const lines = (f.add ?? 0) + (f.del ?? 0)
  return (
    <section ref={box} class="ap-file" data-diff-file={f.path} aria-label={f.path}>
      <div class="cd-head ap-fhead">
        <button type="button" class="ap-fold" aria-expanded={!isShut} onClick={() => v.toggleShut(f.path)} title={f.old ? `${f.old} → ${f.path}` : f.path}>
          <span class="sub" style={{ width: 12 }}>
            {isShut ? '▸' : '▾'}
          </span>
          <span class="mono ellipsis" style={{ fontSize: 12.5 }}>
            <span class="muted">{dir}</span>
            <b>{name}</b>
          </span>
        </button>
        <span class="chip" style={{ color, fontFamily: 'var(--font-ui)' }}>
          {statusName}
        </span>
        <span class="mono" style={{ fontWeight: 700, fontSize: 12 }}>
          <span style={{ color: 'var(--green)' }}>+{f.add ?? 0}</span> <span style={{ color: 'var(--red)' }}>−{f.del ?? 0}</span>
        </span>
        <FileFlagChips review={f.review} checkedAt={v.o.review?.checkedAt ?? null} />
        <span class="grow" />
        <label class="cd-check">
          <input type="checkbox" checked={v.o.isViewed(f)} onChange={e => v.markViewed(f.path, (e.target as HTMLInputElement).checked)} />
          Viewed
        </label>
        {actions?.(f, lineAt)}
      </div>
      {!isShut && (
        <div class="cd-scroll" data-testid="diff" style={isRead ? undefined : { minHeight: Math.min(1600, lines * 20 + 40) }}>
          {d.error && !shown ? (
            <div class="empty">{d.error}</div>
          ) : !shown ? (
            <div class="empty">Reading the diff…</div>
          ) : parsed.isBinary || f.binary ? (
            <div class="empty">A binary file: it changed, and there's no text to show.</div>
          ) : !parsed.hunks.length ? (
            <div class="empty">{f.old ? `Renamed from ${f.old}, nothing in it changed.` : 'No text changes in this file.'}</div>
          ) : (
            <DiffRows
              rows={marked.rows}
              colors={colors}
              cur={cur}
              onGap={openGap}
              plus={line && (l => line.plus(f.path, l))}
              after={line && (r => line.after(f.path, r))}
              marks={{
                cls: i => marked.cls.get(i) ?? '',
                before: i => marked.notes.get(i)?.map(x => <FlagNote key={x.id} flag={x} n={stops.findIndex(s => s.flag.id === x.id) + 1} of={stops.length} mark={on => v.markFlag(x.id, on)} />),
                onFold: openFold,
              }}
            />
          )}
          {shown?.data.isCut && <div class="empty">This file's diff was cut at 1 MB.</div>}
        </div>
      )}
    </section>
  )
}
