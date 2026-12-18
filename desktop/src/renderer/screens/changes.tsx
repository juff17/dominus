import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type Agent, D, ago, call, currentNav, enc, home, messageOf, opened, say, useApi } from '../api.ts'
import { type InlineRow, type Line, LineKind, type SplitRow, changeStarts, inlineRows, marksOf, noteLine, noteText, parseHunks, splitRows } from '../diffrows.ts'
import { AllViewed, DiffRows, DirRow, FileRow, Layout, LayoutSeg, SPLIT_MIN, saveLayout, savedLayout, splitPath as split, statusOf, treeOf, useColors } from '../diffview.tsx'
import { Chevron, Empty, autoFocus } from '../ui.tsx'
import { type FileReview, type Review, flagStops, markRows, scrollToFlag, splitApart } from '../flags.ts'
import { ApartHead, FileFlagChips, FlagCount, FlagNote, ReviewBar } from '../flagview.tsx'
import { nameOf } from './board.tsx'

export type ChangeFile = { path: string; old?: string; status: string; untracked?: boolean; add?: number; del?: number; binary?: boolean; viewed?: boolean; review?: FileReview }
export type Changes = {
  root: string
  branch: string | null
  main: string | null
  base: string
  files: ChangeFile[]
  counts: { work: number; branch: number | null }
  commits: { sha: string; subject: string; at: number }[]
  review?: Review
}
type FileDiff = { path: string; diff: string; isCut: boolean }
export type ChangeView = { base?: string; space: boolean }

export const changesPath = (id: string, v: ChangeView): string => `/v1/agents/${enc(id)}/changes?${new URLSearchParams({ ...(v.base ? { base: v.base } : {}), ...(v.space ? { space: 'true' } : {}) })}`

const typing = (e: KeyboardEvent): boolean => Boolean((e.target as HTMLElement | null)?.closest('input:not([type=checkbox]), textarea, select, [contenteditable], .xterm'))

export const Land = { First: 'first', Last: 'last' } as const
export type Land = (typeof Land)[keyof typeof Land]
export function ChangesTab({ a, list, view, setView, tick, reload, isShown, type, noteBlock }: { a: Agent; list: { data: Changes | null; error: string | null; notApplicable: string | null }; view: ChangeView; setView: (v: ChangeView) => void; tick: number; reload: () => void; isShown: boolean; type: (text: string) => Promise<void>; noteBlock: string }) {
  const c = list.data
  const [layout, setLayoutState] = useState<Layout>(savedLayout)
  const setLayout = (l: Layout) => {
    saveLayout(l)
    setLayoutState(l)
  }
  const [picker, setPicker] = useState(false)
  const [narrow, setNarrow] = useState(false)
  const mainBox = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = mainBox.current
    if (!el) return
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth > 0 && el.clientWidth < SPLIT_MIN))
    ro.observe(el)
    return () => ro.disconnect()
  }, [Boolean(c?.files.length)])
  const shownLayout: Layout = narrow ? Layout.Inline : layout
  const [pathPicked, setPath] = useState<string | null>(null)
  const groups = useMemo(() => splitApart(c?.files ?? []), [c])
  const tree = useMemo(() => treeOf(groups.main), [groups])
  const order = [...tree.flatMap(r => ('file' in r ? [r.file] : [])), ...groups.apart]
  const stops = useMemo(() => flagStops(order), [c])
  const [flagAt, setFlagAt] = useState(-1)
  const [folds, setFolds] = useState<Record<string, ReadonlySet<number>>>({})
  const file = order.find(f => f.path === pathPicked) ?? order[0] ?? null
  const path = file?.path ?? null
  const [full, setFull] = useState<Record<string, Set<number>>>({})
  const opens = path ? full[path] : undefined
  const diffPath = path && isShown ? `/v1/agents/${enc(a.id)}/changes/diff?${new URLSearchParams({ path, ...(view.base ? { base: view.base } : {}), ...(view.space ? { space: 'true' } : {}), ...(opens ? { full: 'true' } : {}) })}` : null
  const diff = useApi<FileDiff>(diffPath, [a.cmd, a.state, tick])
  const sameRead = path ? `${path}\0${view.base ?? ''}\0${view.space}` : ''
  const last = useRef<{ key: string; data: FileDiff; isFull: boolean } | null>(null)
  if (diff.data && path) last.current = { key: sameRead, data: diff.data, isFull: Boolean(opens) }
  const kept = last.current?.key === sameRead ? last.current : null
  const shownDiff = diff.data ?? kept?.data ?? null
  const parsed = useMemo(() => parseHunks(shownDiff?.diff ?? ''), [shownDiff?.diff])
  const isFull = diff.data ? Boolean(opens) : Boolean(kept?.isFull)
  const [tooBig, setTooBig] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (!path || !opens || !diff.data?.isCut) return
    setTooBig(t => new Set([...t, path]))
    setFull(({ [path]: _, ...rest }) => rest)
    say({ isOk: false, message: `${split(path)[1]} is too big to show whole: its unchanged lines stay folded` })
  }, [diff.data])
  const wholeRead = useApi<FileDiff>(diffPath && !opens ? `${diffPath}&full=true` : null, [a.cmd, a.state, tick])
  const wholeText = opens ? diff.data?.diff : wholeRead.data?.diff
  const shownColors = useColors(path, wholeText, sameRead)
  const rawRows: (SplitRow | InlineRow)[] = useMemo(() => (shownLayout === Layout.Split ? splitRows(parsed, isFull, opens) : inlineRows(parsed, isFull, opens)), [parsed, shownLayout, isFull, opens])
  const folded = path ? folds[path] : undefined
  const marked = useMemo(() => markRows(rawRows, file?.review, folded ?? new Set()), [rawRows, file?.review, folded])
  const rows = marked.rows
  const starts = useMemo(() => changeStarts(rows), [rows])
  const marks = useMemo(() => marksOf(rows), [rows])
  const [cur, setCur] = useState(-1)
  const want = useRef<Land | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState<{ path: string; line: Line; text: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [peek, setPeek] = useState<string | null>(null)

  const [ticked, setTicked] = useState<Record<string, boolean>>({})
  useEffect(() => setTicked({}), [list.data])
  const isViewed = (f: ChangeFile): boolean => ticked[f.path] ?? Boolean(f.viewed)
  const openViewed = file ? isViewed(file) : false
  const markViewed = (on: boolean) => {
    if (!file) return
    const p = file.path
    setTicked(t => ({ ...t, [p]: on }))
    setPeek(null)
    void call('PUT', `/v1/agents/${enc(a.id)}/changes/viewed`, { path: p, viewed: on, ...(view.base ? { base: view.base } : {}) }).then(r => {
      const m = messageOf(r)
      if (!m.isOk) {
        say({ isOk: false, message: `Couldn't mark ${split(p)[1]} viewed: ${m.message}` })
        setTicked(({ [p]: _, ...rest }) => rest)
      }
      reload()
    })
  }

  const open = (f: ChangeFile, land: Land | null = null) => {
    want.current = land
    setPath(f.path)
    setCur(-1)
    setNote(null)
    body.current?.scrollTo({ top: 0 })
  }
  const scrollToRow = (i: number) => body.current?.querySelector(`[data-row="${i}"]`)?.scrollIntoView({ block: 'center' })
  const step = (dir: 1 | -1) => {
    const at = cur + dir
    if (at >= 0 && at < starts.length) {
      setCur(at)
      scrollToRow(starts[at])
      return
    }
    const i = order.findIndex(f => f.path === path)
    const next = order[i + dir]
    if (next) open(next, dir === 1 ? Land.First : Land.Last)
  }
  const stepFile = (dir: 1 | -1) => {
    const i = order.findIndex(f => f.path === path)
    const next = order[i + dir]
    if (next) open(next)
  }
  useLayoutEffect(() => {
    if (!want.current || !diff.data || !starts.length) return
    const at = want.current === Land.First ? 0 : starts.length - 1
    want.current = null
    setCur(at)
    scrollToRow(starts[at])
  }, [starts, diff.data])

  const stepFlag = (dir: 1 | -1) => {
    if (!stops.length) return
    const at = flagAt < 0 ? (dir === 1 ? 0 : stops.length - 1) : (flagAt + dir + stops.length) % stops.length
    setFlagAt(at)
    const stop = stops[at]
    if (stop.path !== path) open(order.find(f => f.path === stop.path) ?? order[0])
    setPeek(stop.path)
    scrollToFlag(() => body.current, stop.flag.id)
  }
  const keys = useRef({ step, stepFile, stepFlag })
  keys.current = { step, stepFile, stepFlag }
  useEffect(() => {
    if (!isShown) return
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
  }, [isShown])

  const menu = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!picker) return
    const away = (e: MouseEvent) => !menu.current?.contains(e.target as Node) && !toggle.current?.contains(e.target as Node) && setPicker(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPicker(false)
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc)
    }
  }, [picker])

  const name = nameOf(a)
  const sendNote = async () => {
    if (!note || !note.text.trim() || sending || noteBlock) return
    setSending(true)
    try {
      await type(noteText(note.path, note.line.n ?? 0, note.line.text, note.text))
      say({ isOk: true, message: `Sent to ${name}` })
      setNote(null)
    } catch (err) {
      say({ isOk: false, message: `Couldn't type into ${name}'s terminal: ${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setSending(false)
    }
  }

  if (list.notApplicable) return isShown ? <Empty>{home(list.notApplicable)}</Empty> : null
  if (!c) return isShown ? <Empty>{list.error ?? 'Reading the changes…'}</Empty> : null
  const base = c.base
  const label = base === 'work' ? 'uncommitted changes' : base === 'branch' ? `${c.branch ?? 'HEAD'} against ${c.main}` : base
  const add = c.files.reduce((n, f) => n + (f.add ?? 0), 0)
  const del = c.files.reduce((n, f) => n + (f.del ?? 0), 0)
  const pick = (b: string) => {
    setView({ ...view, base: b })
    setPicker(false)
    setFull({})
  }
  const markAllViewed = (on: boolean) => {
    const paths = order.filter(f => isViewed(f) !== on).map(f => f.path)
    if (!paths.length) return
    setTicked(t => ({ ...t, ...Object.fromEntries(paths.map(p => [p, on])) }))
    setPeek(null)
    void call('PUT', `/v1/agents/${enc(a.id)}/changes/viewed`, { paths, viewed: on, ...(view.base ? { base: view.base } : {}) }).then(r => {
      const m = messageOf(r)
      if (!m.isOk) {
        say({ isOk: false, message: `Couldn't ${on ? 'mark every file viewed' : 'untick every file'}: ${m.message}` })
        setTicked(t => Object.fromEntries(Object.entries(t).filter(([p]) => !paths.includes(p))))
      }
      reload()
    })
  }
  const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`
  const curRow = cur >= 0 ? starts[cur] : -1
  const lineAt = (i: number): number => {
    for (let k = i; k < rows.length; k++) {
      const l = noteLine(rows[k])
      if (l?.n) return l.n
    }
    return 1
  }
  const openGap = (key: number) => {
    if (!path) return
    if (tooBig.has(path)) return say({ isOk: false, message: `${split(path)[1]} is too big to show whole: its unchanged lines stay folded` })
    setFull(f => ({ ...f, [path]: new Set([...(f[path] ?? []), key]) }))
  }
  const plus = (l: Line | null) =>
    l && path ? (
      <button type="button" class="cd-plus" aria-label={`Note to ${name} on line ${l.n}`} onClick={() => setNote({ path, line: l, text: note?.path === path && note.line.n === l.n ? note.text : '' })}>
        +
      </button>
    ) : null
  const noteForm = () =>
    note && (
      <div class="cd-note">
        <form
          aria-label={`Note to ${name} on line ${note.line.n}`}
          onSubmit={e => {
            e.preventDefault()
            void sendNote()
          }}
        >
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span class="sub" style={{ fontSize: 11.5 }}>
              Note to <b style={{ color: 'var(--text)' }}>{name}</b> · {note.path}:{note.line.n}
            </span>
            <textarea
              rows={2}
              value={note.text}
              ref={autoFocus}
              onInput={e => setNote({ ...note, text: (e.target as HTMLTextAreaElement).value })}
              onKeyDown={e => {
                if (e.key === 'Escape') setNote(null)
                else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  void sendNote()
                }
              }}
            />
          </label>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: '1 1 200px', fontSize: 11.5, color: noteBlock ? 'var(--peach)' : 'var(--overlay1)' }}>{noteBlock || 'Typed into its terminal with the file and line'}</span>
            <button type="button" class="b b-line" onClick={() => setNote(null)}>
              Cancel
            </button>
            <button type="submit" class="b b-fill" disabled={sending || !note.text.trim() || Boolean(noteBlock)}>
              {sending ? 'Sending…' : `Send to ${name}`}
            </button>
          </div>
        </form>
      </div>
    )
  const isNoteRow = (r: SplitRow | InlineRow) => note !== null && note.path === path && noteLine(r)?.n === note.line.n

  const [dir, fname] = file ? split(file.path) : ['', '']
  const [letter, color, statusName] = file ? statusOf(file) : ['', '', '']
  return (
    <div class="cd" hidden={!isShown} data-testid="changes">
      <div class="cd-bar">
        <button ref={toggle} type="button" class="b" aria-haspopup="menu" aria-expanded={picker} onClick={() => setPicker(p => !p)} style={{ maxWidth: '100%' }}>
          <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'var(--patina)', strokeWidth: 2, strokeLinecap: 'round' }}>
            <circle cx="6" cy="6" r="2.5" />
            <circle cx="6" cy="18" r="2.5" />
            <circle cx="18" cy="8" r="2.5" />
            <path d="M6 8.5v7M18 10.5c0 4-6 3-11 6" />
          </svg>
          <span class="sub">Compare</span>{' '}
          <b class="ellipsis" style={{ fontWeight: 600 }}>
            {label}
          </b>{' '}
          <Chevron />
        </button>
        <span class="sub" style={{ fontSize: 12 }}>
          {files(c.files.length)} · <b class="mono" style={{ color: 'var(--green)' }}>+{add}</b> <b class="mono" style={{ color: 'var(--red)' }}>−{del}</b>
        </span>
        {c.review !== undefined && <ReviewBar review={c.review ?? null} files={c.files} stops={stops} at={flagAt} step={stepFlag} />}
        <span class="grow" />
        <AllViewed done={order.filter(isViewed).length} total={order.length} set={markAllViewed} />
        <LayoutSeg layout={layout} narrow={narrow} setLayout={setLayout} />
        <button type="button" class="b" aria-label="Previous change" title="Previous change (p)" onClick={() => step(-1)}>
          ↑
        </button>
        <button type="button" class="b" aria-label="Next change" title="Next change (n)" onClick={() => step(1)}>
          ↓
        </button>
        {picker && (
          <div ref={menu} class="menu cd-menu" role="menu" aria-label="Compare against">
            <span class="cap">Compare against</span>
            {[
              { key: 'work', label: 'Uncommitted changes', sub: 'the working tree against HEAD', n: c.counts.work },
              ...(c.counts.branch !== null && c.main ? [{ key: 'branch', label: `${c.branch ?? 'HEAD'} against ${c.main}`, sub: `everything since it left ${c.main}, committed or not`, n: c.counts.branch }] : []),
            ].map(o => (
              <button type="button" key={o.key} class="menu-opt" role="menuitemradio" aria-checked={base === o.key} onClick={() => pick(o.key)}>
                <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontWeight: 600 }}>{o.label}</span>
                  <span class="sub ellipsis">{o.sub}</span>
                </span>
                <span class="mono sub" style={{ fontSize: 11 }}>
                  {files(o.n)}
                </span>
              </button>
            ))}
            {c.commits.length > 0 && (
              <>
                <span class="rule" />
                <span class="cap">{c.main ? 'One commit on this branch' : 'One commit'}</span>
                {c.commits.map(x => (
                  <button type="button" key={x.sha} class="menu-opt" role="menuitemradio" aria-checked={base === x.sha} onClick={() => pick(x.sha)}>
                    <span class="mono" style={{ fontSize: 11.5, color: 'var(--yellow)' }}>
                      {x.sha}
                    </span>
                    <span class="ellipsis grow">{x.subject}</span>
                    <span class="sub">{ago(x.at)}</span>
                  </button>
                ))}
              </>
            )}
            <span class="rule" />
            <label class="cd-check" style={{ minHeight: 32, gap: 9, padding: '0 10px', fontSize: 12.5, color: 'var(--text)' }}>
              <input type="checkbox" checked={view.space} onChange={e => setView({ ...view, space: (e.target as HTMLInputElement).checked })} />
              Ignore whitespace
            </label>
          </div>
        )}
      </div>

      {list.error && (
        <div class="banner" role="alert" style={{ margin: '0 18px 10px' }}>
          {list.error}
        </div>
      )}
      {!order.length ? (
        <Empty>No changes against {label}.</Empty>
      ) : (
        <div class="cd-frame">
          <nav class="cd-files" aria-label="Changed files">
            {tree.map(r => ('dir' in r ? <DirRow key={`d:${r.dir}`} dir={r.dir} /> : <FileRow key={r.file.path} f={r.file} inDir={r.inDir} on={r.file.path === path} isDone={isViewed(r.file)} pick={() => open(r.file)} extra={<FlagCount review={r.file.review} />} />))}
            {groups.apart.length > 0 && <ApartHead count={groups.apart.length} />}
            {groups.apart.map(f => (
              <FileRow key={f.path} f={f} inDir={false} on={f.path === path} isDone={isViewed(f)} pick={() => open(f)} extra={<FlagCount review={f.review} />} />
            ))}
            <span class="cd-keys">n p next change · {stops.length ? 'f F next flag · ' : ''}j k next file</span>
          </nav>

          {file && (
            <section ref={mainBox} class="cd-main" aria-label={file.path}>
              <div class="cd-head">
                <span class="mono ellipsis" style={{ fontSize: 12.5 }} title={file.old ? `${file.old} → ${file.path}` : file.path}>
                  <span class="muted">{dir}</span>
                  <b>{fname}</b>
                </span>
                <span class="chip" style={{ color, fontFamily: 'var(--font-ui)' }}>
                  {statusName}
                </span>
                <span class="mono" style={{ fontWeight: 700, fontSize: 12 }}>
                  <span style={{ color: 'var(--green)' }}>+{file.add ?? 0}</span> <span style={{ color: 'var(--red)' }}>−{file.del ?? 0}</span>
                </span>
                <FileFlagChips review={file.review} checkedAt={c.review?.checkedAt ?? null} />
                <span class="grow" />
                <label class="cd-check">
                  <input type="checkbox" checked={openViewed} onChange={e => markViewed((e.target as HTMLInputElement).checked)} />
                  Viewed
                </label>
                <button type="button" class="b" disabled={letter === 'D'} title={letter === 'D' ? 'Deleted: nothing to open' : undefined} onClick={() => void D().open.file(`${c.root}/${file.path}`, lineAt(curRow >= 0 ? curRow : (starts[0] ?? 0))).then(opened)}>
                  Open in editor
                </button>
              </div>
              <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
                <div ref={body} class="cd-scroll" data-testid="diff-body">
                  {openViewed && peek !== file.path ? (
                    <div class="empty">
                      Viewed. It opens again when the file changes.{' '}
                      <button type="button" class="link" style={{ color: 'var(--patina)' }} onClick={() => setPeek(file.path)}>
                        Show it
                      </button>
                    </div>
                  ) : diff.error && !diff.data ? (
                    <div class="empty">{diff.error}</div>
                  ) : !shownDiff ? (
                    <div class="empty">Reading the diff…</div>
                  ) : parsed.isBinary ? (
                    <div class="empty">A binary file: it changed, and there's no text to show.</div>
                  ) : !parsed.hunks.length ? (
                    <div class="empty">{file.old ? `Renamed from ${file.old}, nothing in it changed.` : 'No text changes in this file.'}</div>
                  ) : (
                    <DiffRows
                      rows={rows}
                      colors={shownColors}
                      cur={curRow}
                      onGap={openGap}
                      plus={plus}
                      after={r => isNoteRow(r) && noteForm()}
                      marks={{
                        cls: i => marked.cls.get(i) ?? '',
                        before: i => marked.notes.get(i)?.map(f => <FlagNote key={f.id} flag={f} n={stops.findIndex(s => s.flag.id === f.id) + 1} of={stops.length} />),
                        onFold: key => path && setFolds(f => ({ ...f, [path]: new Set([...(f[path] ?? []), key]) })),
                      }}
                    />
                  )}
                  {shownDiff?.isCut && <div class="empty">This file's diff was cut at 1 MB.</div>}
                </div>
                <div class="cd-strip" aria-hidden="true">
                  {marks.map(m => (
                    <span key={`${m.top}:${m.kind}`} style={{ top: `${m.top * 100}%`, height: `${m.height * 100}%`, background: m.kind === LineKind.Del ? 'var(--red)' : 'var(--green)' }} />
                  ))}
                </div>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  )
}
