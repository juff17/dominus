import type { ComponentChildren } from 'preact'
import { memo } from 'preact/compat'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { currentNav, say, useApi } from './api.ts'
import type { Got } from './endpoints.ts'
import { type InlineRow, type Line, type SplitRow, inlineRows, noteLine, parseHunks, splitRows } from './diffrows.ts'
import { AllViewed, DirRow, FileRow, type Layout, LayoutSeg, SPLIT_MIN, type TreeFile, saveLayout, savedLayout, splitPath, statusOf, treeOf, useColors } from './diffview.tsx'
import { useAdjust } from './effects.ts'
import { type FileReview, type FlagSpot, type Review, flagIndex, flagStops, markRows, nextFlag, scrollToFlag } from './flags.ts'
import { FileFlagChips, FlagCount, type FlagMarking, FlagNote, ReviewBar, useFlagMarks } from './flagview.tsx'
import { LongRows } from './longrows.tsx'
import { Banner, Check, Ink, LineCount, Stepper, Tag } from './parts.tsx'
import { type Start, nextStart, startsOf } from './rowblocks.ts'
import { useSameList } from './samelist.ts'
import { Tone } from './states.ts'
import { Chevron, ICON } from './icons.tsx'
import { Empty } from './ui.tsx'
import { Button, IconButton } from './button.tsx'

export type ViewerFile = TreeFile & { rev?: string; review?: FileReview }
export type DiffSource = { key: string; url: (f: ViewerFile, full: boolean) => string }
type Row = SplitRow | InlineRow
type Read = Pick<Got<'GET /v1/agents/{agentId}/changes/diff'>, 'diff' | 'isCut'> & { rev?: string | null }
type Spot = Start & { path: string }
type LineNote = { path: string; isAt: (r: Row) => boolean; form: () => ComponentChildren }
export type LineTools = { plus: (path: string, l: Line | null) => ComponentChildren; note: LineNote | null }
type FileActions<F extends ViewerFile> = (f: F, lineAt: () => number) => ComponentChildren

type Options<F extends ViewerFile> = {
  files: readonly F[]
  source: DiffSource
  beat?: number
  isViewed: (f: F) => boolean
  setViewed: ((paths: string[], on: boolean, seen?: string) => void) | null
  marks: FlagMarking
  scroller: HTMLElement | null
  review?: Review
  isActive: boolean
  barH?: number
}

const NO_FLAGS: readonly string[] = []
const TREE_KEY = 'dominus.changes.tree'
const typing = (e: KeyboardEvent): boolean => Boolean((e.target as HTMLElement | null)?.closest('input:not([type=checkbox]), textarea, select, [contenteditable], .xterm'))
const fileEl = (root: HTMLElement | null, path: string) => root?.querySelector<HTMLElement>(`[data-diff-file="${CSS.escape(path)}"]`) ?? null
const setIn = (s: Set<string>, path: string, isIn: boolean) => void (isIn ? s.add(path) : s.delete(path))
const without = (s: ReadonlySet<string>, drop: readonly string[]) => new Set([...s].filter(p => !drop.includes(p)))

export function useChangesViewer<F extends ViewerFile>(o: Options<F>) {
  const { source, scroller } = o
  const marked = useFlagMarks(o.files, o.marks)
  const files = useSameList(marked.files, f => f.path)
  const tree = useMemo(() => treeOf(files), [files])
  const order = useMemo(() => tree.flatMap(r => ('file' in r ? [r.file] : [])), [tree])
  const stops = useMemo(() => flagStops(order), [order])
  const flagIds = useSameList(useMemo(() => stops.map(s => s.flag.id), [stops]), id => id)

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
  useAdjust(() => {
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
        if (now) add.push(f.path)
      } else if (before !== now) (now ? add : drop).push(f.path)
    }
    if (isFresh) setShut(new Set(add))
    else if (add.length || drop.length) setShut(s => without(new Set([...s, ...add]), drop))
  }, [source.key, viewedSig], { isAtStart: true })
  const toggleShut = (path: string) => setShut(s => (s.has(path) ? without(s, [path]) : new Set([...s, path])))

  const [at, setAt] = useState<string | null>(null)
  const bar = useRef(0)
  bar.current = o.barH ?? 0
  const pinned = useRef<string | null>(null)
  const want = useRef<{ path: string; dir: 1 | -1 } | null>(null)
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
      want.current = null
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
  const starts = useRef(new Map<string, readonly Start[]>())
  const pin = (path: string) => {
    want.current = null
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
    const show = () => {
      const row = fileEl(scroller, s.path)?.querySelector(`[data-row="${s.row}"]`)
      row?.scrollIntoView({ block: 'center' })
      return Boolean(row)
    }
    if (!show()) requestAnimationFrame(show)
  }
  const setStarts = (path: string, its: readonly Start[] | null) => {
    if (its) starts.current.set(path, its)
    else starts.current.delete(path)
  }
  const land = (path: string, its: readonly Start[]) => {
    if (want.current?.path !== path) return
    const to = nextStart(its, null, want.current.dir)
    want.current = null
    if (to) goRow({ path, ...to })
  }
  const here = () => at ?? cur?.path ?? order[0]?.path ?? null
  const step = (dir: 1 | -1) => {
    const path = here()
    const i = order.findIndex(f => f.path === path)
    if (!path || i < 0) return
    const to = nextStart(starts.current.get(path) ?? [], cur?.path === path ? cur.place : null, dir)
    if (to) return goRow({ path, ...to })
    for (let j = i + dir; j >= 0 && j < order.length; j += dir) {
      const next = order[j].path
      if (shut.has(next)) continue
      const its = starts.current.get(next)
      if (its === undefined) {
        jump(next)
        want.current = { path: next, dir }
        return
      }
      const first = nextStart(its, null, dir)
      if (first) return goRow({ path: next, ...first })
    }
  }
  const stepFile = (dir: 1 | -1) => {
    const i = order.findIndex(f => f.path === here())
    const next = order[i + dir]
    if (next) jump(next.path)
  }
  const [flagSpot, setFlagSpot] = useState<FlagSpot | null>(null)
  const flagAt = flagIndex(flagIds, flagSpot)
  const stepFlag = (dir: 1 | -1) => {
    if (!stops.length) return
    const k = nextFlag(flagIds, flagSpot, dir)
    setFlagSpot({ id: flagIds[k], before: flagIds.slice(0, k) })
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

  const markViewed = (path: string, on: boolean, seen?: string) => {
    o.setViewed?.([path], on, seen)
    if (!on) return
    requestAnimationFrame(() => {
      const el = fileEl(scroller, path)
      if (el && scroller && el.getBoundingClientRect().top < scroller.getBoundingClientRect().top + bar.current) el.scrollIntoView({ block: 'start' })
    })
  }
  const markAll = (on: boolean) => {
    const paths = order.filter(f => o.isViewed(f) !== on).map(f => f.path)
    if (paths.length) o.setViewed?.(paths, on)
  }

  const now: Acts = { jump, toggleShut, setStarts, land, markFlag: marked.markFlag, markViewed }
  const acts = useRef(now)
  acts.current = now
  const reads = useRef({ near: new Set<string>(), behind: new Set<string>() }).current

  return { o, tree, order, stops, flagIds, layout: isNarrow ? ('inline' as const) : layout, savedLayout: layout, setLayout, isNarrow, setBox, isTreeShown, setTreeShown, dirsShut, toggleDir, shut, setShut, at, cur, step, flagAt, stepFlag, markAll, acts, reads }
}

type Acts = {
  jump: (path: string) => void
  toggleShut: (path: string) => void
  setStarts: (path: string, its: readonly Start[] | null) => void
  land: (path: string, its: readonly Start[]) => void
  markFlag: (id: string, on: boolean) => void
  markViewed: (path: string, on: boolean, seen?: string) => void
}
type Reads = { near: Set<string>; behind: Set<string> }

export type Viewer<F extends ViewerFile> = ReturnType<typeof useChangesViewer<F>>

const TreeButton = ({ isShown, set }: { isShown: boolean; set: (on: boolean) => void }) => {
  const label = isShown ? 'Hide file tree' : 'Show file tree'
  return (
    <IconButton icon={ICON.tree} label={label} aria-expanded={isShown} onClick={() => set(!isShown)} />
  )
}

type TreeRowProps = { f: ViewerFile; inDir: boolean; on: boolean; isDone: boolean; acts: { current: Acts } }
const TreeRow = memo(({ f, acts, ...row }: TreeRowProps) => <FileRow f={f} {...row} pick={() => acts.current.jump(f.path)} extra={<FlagCount review={f.review} />} />)

export function FileTree<F extends ViewerFile>({ v }: { v: Viewer<F> }) {
  if (!v.isTreeShown)
    return (
      <div class="cd-rail">
        <TreeButton isShown={false} set={v.setTreeShown} />
      </div>
    )
  let dir = ''
  const row = (f: F, inDir: boolean) => <TreeRow key={f.path} f={f} inDir={inDir} on={f.path === v.at} isDone={v.o.isViewed(f)} acts={v.acts} />
  return (
    <nav class="cd-files" aria-label="Changed files">
      <div class="cd-tree-head">
        <span class="grow">Files</span>
        <TreeButton isShown set={v.setTreeShown} />
      </div>
      {v.tree.map(r => {
        if ('dir' in r) {
          dir = r.dir
          return <DirRow key={`d:${r.dir}`} dir={r.dir} isShut={v.dirsShut.has(r.dir)} toggle={() => v.toggleDir(r.dir)} />
        }
        return r.inDir && v.dirsShut.has(dir) ? null : row(r.file, r.inDir)
      })}
      {v.o.isActive && (
        <div class="key-hints">
          <span>
            <kbd>n</kbd> <kbd>p</kbd> next change
          </span>
          {v.stops.length > 0 && (
            <span>
              <kbd>f</kbd> <kbd>F</kbd> next flag
            </span>
          )}
          <span>
            <kbd>j</kbd> <kbd>k</kbd> next file
          </span>
        </div>
      )}
    </nav>
  )
}

export function DiffTools<F extends ViewerFile>({ v, children }: { v: Viewer<F>; children?: ComponentChildren }) {
  const files = v.order
  const n = files.length
  return (
    <>
      {children}
      <span class="said">
        {n} {n === 1 ? 'file' : 'files'} · <LineCount add={files.reduce((s, f) => s + (f.add ?? 0), 0)} del={files.reduce((s, f) => s + (f.del ?? 0), 0)} />
      </span>
      {v.o.review !== undefined && <ReviewBar review={v.o.review ?? null} files={files} stops={v.stops} at={v.flagAt} step={v.stepFlag} />}
      <span class="grow" />
      {v.o.setViewed && <AllViewed done={files.filter(v.o.isViewed).length} total={n} set={v.markAll} />}
      {n > 1 && (
        <Button onClick={() => v.setShut(v.shut.size ? new Set() : new Set(files.map(f => f.path)))}>
          {v.shut.size ? 'Expand all' : 'Collapse all'}
        </Button>
      )}
      <LayoutSeg layout={v.savedLayout} narrow={v.isNarrow} setLayout={v.setLayout} />
      <Stepper isVertical prev={{ label: 'Previous change', title: 'Previous change (p)', onClick: () => v.step(-1) }} next={{ label: 'Next change', title: 'Next change (n)', onClick: () => v.step(1) }} />
    </>
  )
}

export function FileList<F extends ViewerFile>({ v, line, actions }: { v: Viewer<F>; line?: LineTools; actions?: FileActions<F> }) {
  const { source, scroller, isActive, isViewed, beat, review } = v.o
  const flagAt = v.stops[v.flagAt]
  return (
    <>
      {v.order.map(f => (
        <FileView
          key={`${source.key}:${f.path}`}
          f={f}
          source={source}
          scroller={scroller}
          acts={v.acts}
          reads={v.reads}
          isPaused={!isActive && v.reads.near.has(f.path)}
          beat={v.reads.behind.has(f.path) ? beat : undefined}
          isShut={v.shut.has(f.path)}
          isDone={isViewed(f)}
          canTick={v.o.setViewed !== null}
          layout={v.layout}
          place={v.cur?.path === f.path ? v.cur.place : null}
          flagIds={f.review?.flags.length ? v.flagIds : NO_FLAGS}
          flagAt={flagAt?.path === f.path ? flagAt.flag.id : undefined}
          checkedAt={review?.checkedAt ?? null}
          plus={line?.plus}
          note={line?.note?.path === f.path ? line.note : null}
          actions={actions}
        />
      ))}
    </>
  )
}

function useFileDiff(url: string | null, rev: string | undefined, beat: number | undefined) {
  const last = useRef<{ url: string | null; isBehind: boolean }>({ url: null, isBehind: false })
  const isBehind = () => last.current.url === url && last.current.isBehind
  const read = useApi<Read>(url, [isBehind() ? beat : undefined])
  if (read.data || read.error) last.current = { url, isBehind: read.error !== null || read.data?.rev !== rev }
  return { ...read, isBehind: isBehind() }
}

type FileProps<F extends ViewerFile> = {
  f: F
  source: DiffSource
  scroller: HTMLElement | null
  acts: { current: Acts }
  reads: Reads
  isPaused: boolean
  beat?: number
  isShut: boolean
  isDone: boolean
  canTick: boolean
  layout: Layout
  place: number | null
  flagIds: readonly string[]
  flagAt?: string
  checkedAt: number | null
  plus?: LineTools['plus']
  note: LineNote | null
  actions?: FileActions<F>
}

const FileView = memo(OneFile) as typeof OneFile

function OneFile<F extends ViewerFile>({ f, source, scroller, acts, reads, isPaused, beat, isShut, isDone, canTick, layout, place, flagIds, flagAt, checkedAt, plus, note, actions }: FileProps<F>) {
  const box = useRef<HTMLElement>(null)
  const [isNear, setNear] = useState(false)
  useEffect(() => {
    const el = box.current
    if (!el || !scroller || isNear) return
    const io = new IntersectionObserver(es => es.some(e => e.isIntersecting) && setNear(true), { root: scroller, rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [scroller, isNear])
  const [opens, setOpens] = useState<ReadonlySet<number> | null>(null)
  const [isTooBig, setTooBig] = useState(false)
  const isOpen = isNear && !isShut && !isPaused
  const d = useFileDiff(isOpen ? source.url(f, Boolean(opens)) : null, f.rev, beat)
  const last = useRef<{ data: Read; isFull: boolean } | null>(null)
  if (d.data) last.current = { data: d.data, isFull: Boolean(opens) }
  const shown = last.current
  useEffect(() => {
    if (!opens || !d.data?.isCut) return
    setTooBig(true)
    setOpens(null)
    say({ isOk: false, message: `${splitPath(f.path)[1]} is too big to show whole: its unchanged lines stay folded` })
  }, [d.data])
  const whole = useFileDiff(isOpen && !opens && !f.binary ? source.url(f, true) : null, f.rev, beat)
  setIn(reads.near, f.path, isNear)
  setIn(reads.behind, f.path, d.isBehind || whole.isBehind)
  const colors = useColors(f.path, opens ? d.data?.diff : whole.data?.diff, `${source.key}:${f.path}`)
  const parsed = useMemo(() => parseHunks(shown?.data.diff ?? ''), [shown?.data.diff])
  const isFull = Boolean(shown?.isFull)
  const rows: Row[] = useMemo(() => (layout === 'split' ? splitRows(parsed, isFull, opens ?? undefined) : inlineRows(parsed, isFull, opens ?? undefined)), [parsed, layout, isFull, opens])
  const marked = useMemo(() => markRows(rows, f.review), [rows, f.review])
  const starts = useMemo(() => startsOf(rows), [rows])
  const cur = useMemo(() => starts.find(s => s.place === place)?.row ?? -1, [starts, place])
  const isRead = shown !== null
  useEffect(() => {
    if (!isRead || isShut) return
    acts.current.setStarts(f.path, starts)
    return () => acts.current.setStarts(f.path, null)
  }, [isRead, isShut, starts])
  useLayoutEffect(() => {
    if (isRead && !isShut) acts.current.land(f.path, starts)
  }, [isRead, isShut, starts])
  const lineAt = (): number => {
    for (let k = cur >= 0 ? cur : (starts[0]?.row ?? 0); k < rows.length; k++) {
      const l = noteLine(rows[k])
      if (l?.n) return l.n
    }
    return 1
  }
  const openGap = (key: number) => {
    if (isTooBig) return say({ isOk: false, message: `${splitPath(f.path)[1]} is too big to show whole: its unchanged lines stay folded` })
    setOpens(o => new Set([...(o ?? []), key]))
  }
  const flagRow = [...marked.notes].find(([, flags]) => flags.some(x => x.id === flagAt))?.[0]
  const noteRow = note ? rows.findIndex(note.isAt) : -1
  const [dir, name] = splitPath(f.path)
  const [, tone, statusName] = statusOf(f)
  const lines = (f.add ?? 0) + (f.del ?? 0)
  return (
    <section ref={box} class="ap-file" data-diff-file={f.path} aria-label={f.path}>
      <div class="cd-head ap-fhead">
        <button type="button" class="ap-fold" aria-expanded={!isShut} onClick={() => acts.current.toggleShut(f.path)} title={f.old ? `${f.old} → ${f.path}` : f.path}>
          <Chevron isShut={isShut} />
          <span class="mono ellipsis">
            <span class="muted">{dir}</span>
            <b>{name}</b>
          </span>
        </button>
        <Tag>
          <Ink tone={tone}>{statusName}</Ink>
        </Tag>
        <LineCount add={f.add ?? 0} del={f.del ?? 0} />
        <FileFlagChips review={f.review} checkedAt={checkedAt} />
        <span class="grow" />
        {canTick && (
          <Check on={isDone} onChange={on => acts.current.markViewed(f.path, on, (!isShut && shown?.data.rev) || undefined)}>
            Viewed
          </Check>
        )}
        {actions?.(f, lineAt)}
      </div>
      {!isShut && (
        <div class="cd-scroll" data-testid="diff" style={isRead ? undefined : { minHeight: Math.min(1600, lines * 20 + 40) }}>
          {d.error && !shown ? (
            <div class="pane-said">
              <Banner tone={Tone.Danger}>Couldn’t read the diff: {d.error}</Banner>
            </div>
          ) : !shown ? (
            <Empty>Reading the diff…</Empty>
          ) : parsed.isBinary || f.binary ? (
            <Empty>A binary file: it changed, and there’s no text to show.</Empty>
          ) : !parsed.hunks.length ? (
            <>
              {note?.form()}
              <Empty>{f.old ? `Renamed from ${f.old}, nothing in it changed.` : 'No text changes in this file.'}</Empty>
            </>
          ) : (
            <>
              {note && noteRow < 0 && note.form()}
              <LongRows
                scroller={scroller}
                held={[cur, flagRow ?? -1]}
                note={note && noteRow >= 0 ? { row: noteRow, form: note.form() } : null}
                rows={rows}
                colors={colors}
                cur={cur}
                onGap={openGap}
                plus={plus && (l => plus(f.path, l))}
                marks={{
                  cls: i => marked.cls.get(i) ?? '',
                  before: i => marked.notes.get(i)?.map(x => <FlagNote key={x.id} flag={x} n={flagIds.indexOf(x.id) + 1} of={flagIds.length} mark={on => acts.current.markFlag(x.id, on)} />),
                }}
              />
            </>
          )}
          {shown?.data.isCut && <Empty>This file’s diff was cut at 1 MB.</Empty>}
        </div>
      )}
    </section>
  )
}
