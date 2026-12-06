// A session's Changes tab: the files the agent changed, as VS Code's diff
// shows them. The files by folder down the side, the open one side by side
// or inline, n and p between its changes, j and k between files. What it's
// measured from is picked: the uncommitted changes, the branch against main,
// or one commit. A note on a line is typed into the agent's terminal.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type Agent, D, ago, currentNav, enc, opened, say, useApi } from '../api.ts'
import { type InlineRow, type Line, type Side, type SplitRow, changeStarts, inlineRows, marksOf, noteLine, noteText, parseHunks, splitRows } from '../diffrows.ts'
import { Empty, autoFocus } from '../ui.tsx'
import { nameOf } from './board.tsx'

export type ChangeFile = { path: string; old?: string; status: string; untracked?: boolean; add?: number; del?: number; binary?: boolean }
export type Changes = {
  root: string
  branch: string | null
  main: string | null
  base: string
  files: ChangeFile[]
  counts: { work: number; branch: number | null }
  commits: { sha: string; subject: string; at: number }[]
}
type FileDiff = { path: string; diff: string; isCut: boolean }
// What the list is read against: a base (none: dominusd's default) and
// whether whitespace counts.
export type ChangeView = { base?: string; space: boolean }

export const changesPath = (id: string, v: ChangeView): string => `/v1/agents/${enc(id)}/changes?${new URLSearchParams({ ...(v.base ? { base: v.base } : {}), ...(v.space ? { space: 'true' } : {}) })}`

const STATUS: Record<string, [string, string]> = {
  M: ['var(--yellow)', 'Modified'],
  A: ['var(--green)', 'Added'],
  D: ['var(--red)', 'Deleted'],
  R: ['var(--blue)', 'Renamed'],
  C: ['var(--blue)', 'Copied'],
  U: ['var(--peach)', 'Conflicted'],
  T: ['var(--yellow)', 'Type changed'],
}
const statusOf = (f: ChangeFile): [string, string, string] => {
  const letter = STATUS[f.status] ? f.status : 'M'
  const [color, name] = STATUS[letter]
  return [letter, color, f.untracked ? 'Added, not yet tracked' : name]
}

// Side by side or inline, kept for the whole app.
const LAYOUT_KEY = 'dominus.changes.layout'
type Layout = 'split' | 'inline'
const savedLayout = (): Layout => (localStorage.getItem(LAYOUT_KEY) === 'inline' ? 'inline' : 'split')
// The diff's width, at least, for side by side: each side's text gets about
// a third of it.
const SPLIT_MIN = 640

// Files marked viewed, per agent, by what they were when marked: one that
// changes since unfolds. Kept while the app runs.
const viewed = new Map<string, Map<string, string>>()
const countsSig = (f: ChangeFile): string => `${f.status}:${f.add ?? 0}:${f.del ?? 0}`
const textHash = (s: string): string => {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

const split = (p: string): [string, string] => {
  const i = p.lastIndexOf('/') + 1
  return [p.slice(0, i), p.slice(i)]
}

// The files grouped by folder, folders first as the tree shows them, files
// at the top of the repo last: the order j and k go through.
type TreeRow = { dir: string } | { file: ChangeFile; inDir: boolean }
function treeOf(files: readonly ChangeFile[]): TreeRow[] {
  const byDir = new Map<string, ChangeFile[]>()
  for (const f of files) {
    const [dir] = split(f.path)
    byDir.set(dir, [...(byDir.get(dir) ?? []), f])
  }
  const dirs = [...byDir.keys()].sort((a, b) => (!a ? 1 : !b ? -1 : a.localeCompare(b)))
  return dirs.flatMap(dir => [...(dir ? [{ dir: dir.replace(/\/$/, '') }] : []), ...(byDir.get(dir) ?? []).map(file => ({ file, inDir: Boolean(dir) }))])
}

// A key typed into a field is the field's; a ticked box (Viewed) takes none.
const typing = (e: KeyboardEvent): boolean => Boolean((e.target as HTMLElement | null)?.closest('input:not([type=checkbox]), textarea, select, [contenteditable], .xterm'))

export function ChangesTab({ a, list, view, setView, tick, isShown, type, noteBlock }: { a: Agent; list: { data: Changes | null; error: string | null }; view: ChangeView; setView: (v: ChangeView) => void; tick: number; isShown: boolean; type: (text: string) => Promise<void>; noteBlock: string }) {
  const c = list.data
  const [layout, setLayoutState] = useState<Layout>(savedLayout)
  const setLayout = (l: Layout) => {
    localStorage.setItem(LAYOUT_KEY, l)
    setLayoutState(l)
  }
  const [picker, setPicker] = useState(false)
  // Side by side needs room: in a narrow window it shows inline, and the
  // choice is kept for when there's room again.
  const [narrow, setNarrow] = useState(false)
  const mainBox = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = mainBox.current
    if (!el) return
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth > 0 && el.clientWidth < SPLIT_MIN))
    ro.observe(el)
    return () => ro.disconnect()
  }, [Boolean(c?.files.length)])
  const shownLayout: Layout = narrow ? 'inline' : layout
  const [pathPicked, setPath] = useState<string | null>(null)
  const tree = useMemo(() => treeOf(c?.files ?? []), [c])
  const order = tree.flatMap(r => ('file' in r ? [r.file] : []))
  // The file picked stays open while it's listed; one that left the list
  // gives way to the first.
  const file = order.find(f => f.path === pathPicked) ?? order[0] ?? null
  const path = file?.path ?? null
  // A gap opened reads the file whole; each file remembers its own.
  const [full, setFull] = useState<Record<string, Set<number>>>({})
  const opens = path ? full[path] : undefined
  // Read only while the tab shows: behind another, the last one stays.
  const diffPath = path && isShown ? `/v1/agents/${enc(a.id)}/changes/diff?${new URLSearchParams({ path, ...(view.base ? { base: view.base } : {}), ...(view.space ? { space: 'true' } : {}), ...(opens ? { full: 'true' } : {}) })}` : null
  const diff = useApi<FileDiff>(diffPath, [a.cmd, a.state, tick])
  // While the whole file loads, what was there stays up.
  // Only for the same file against the same base: another base's diff
  // would give a note the wrong line.
  const sameRead = path ? `${path}\0${view.base ?? ''}\0${view.space}` : ''
  const last = useRef<{ key: string; data: FileDiff; isFull: boolean } | null>(null)
  if (diff.data && path) last.current = { key: sameRead, data: diff.data, isFull: Boolean(opens) }
  const kept = last.current?.key === sameRead ? last.current : null
  const shownDiff = diff.data ?? kept?.data ?? null
  const parsed = useMemo(() => parseHunks(shownDiff?.diff ?? ''), [shownDiff?.diff])
  const isFull = diff.data ? Boolean(opens) : Boolean(kept?.isFull)
  // A file too big to read whole (its whole diff cut at 1 MB) keeps its
  // unchanged lines folded: the cut would hide its later changes.
  const [tooBig, setTooBig] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    if (!path || !opens || !diff.data?.isCut) return
    setTooBig(t => new Set([...t, path]))
    setFull(({ [path]: _, ...rest }) => rest)
    say({ isOk: false, message: `${split(path)[1]} is too big to show whole: its unchanged lines stay folded` })
  }, [diff.data])
  const rows: (SplitRow | InlineRow)[] = useMemo(() => (shownLayout === 'split' ? splitRows(parsed, isFull, opens) : inlineRows(parsed, isFull, opens)), [parsed, shownLayout, isFull, opens])
  const starts = useMemo(() => changeStarts(rows), [rows])
  const marks = useMemo(() => marksOf(rows), [rows])
  const [cur, setCur] = useState(-1)
  // Where to land once the next file's rows are in: its first change or its last.
  const want = useRef<'first' | 'last' | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState<{ path: string; line: Line; text: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [peek, setPeek] = useState<string | null>(null)

  const seen = viewed.get(a.id) ?? new Map<string, string>()
  const isViewed = (f: ChangeFile): boolean => seen.get(f.path)?.startsWith(`${countsSig(f)}#`) ?? false
  // The open file unfolds when its diff isn't the one marked viewed.
  const openViewed = file ? isViewed(file) && (!diff.data || seen.get(file.path) === `${countsSig(file)}#${textHash(diff.data.diff)}`) : false
  const [, bump] = useState(0)
  const markViewed = (on: boolean) => {
    if (!file || !diff.data) return
    const m = viewed.get(a.id) ?? new Map<string, string>()
    if (on) m.set(file.path, `${countsSig(file)}#${textHash(diff.data.diff)}`)
    else m.delete(file.path)
    viewed.set(a.id, m)
    setPeek(null)
    bump(n => n + 1)
  }

  const open = (f: ChangeFile, land: 'first' | 'last' | null = null) => {
    want.current = land
    setPath(f.path)
    setCur(-1)
    setNote(null)
    body.current?.scrollTo({ top: 0 })
  }
  const scrollToRow = (i: number) => body.current?.querySelector(`[data-row="${i}"]`)?.scrollIntoView({ block: 'center' })
  // n and p: the next change, on into the next file past the last.
  const step = (dir: 1 | -1) => {
    const at = cur + dir
    if (at >= 0 && at < starts.length) {
      setCur(at)
      scrollToRow(starts[at])
      return
    }
    const i = order.findIndex(f => f.path === path)
    const next = order[i + dir]
    if (next) open(next, dir === 1 ? 'first' : 'last')
  }
  const stepFile = (dir: 1 | -1) => {
    const i = order.findIndex(f => f.path === path)
    const next = order[i + dir]
    if (next) open(next)
  }
  useLayoutEffect(() => {
    if (!want.current || !diff.data || !starts.length) return
    const at = want.current === 'first' ? 0 : starts.length - 1
    want.current = null
    setCur(at)
    scrollToRow(starts[at])
  }, [starts, diff.data])

  // n p j k, while the tab shows and nothing else has the keys.
  const keys = useRef({ step, stepFile })
  keys.current = { step, stepFile }
  useEffect(() => {
    if (!isShown) return
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e) || currentNav().dialog || document.querySelector('.scrim')) return
      const k = e.key.toLowerCase()
      const go = k === 'n' ? () => keys.current.step(1) : k === 'p' ? () => keys.current.step(-1) : k === 'j' ? () => keys.current.stepFile(1) : k === 'k' ? () => keys.current.stepFile(-1) : null
      if (!go) return
      e.preventDefault()
      go()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isShown])

  // The picker closes on a click elsewhere or Escape.
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!picker) return
    const away = (e: MouseEvent) => !menu.current?.contains(e.target as Node) && setPicker(false)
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
  const sideOf = (s: Side, i: number, right: boolean) =>
    s ? (
      <div class={`cd-side ${s.kind === 'del' ? 'cd-del' : s.kind === 'add' ? 'cd-add' : ''}`}>
        <span class="cd-n">{s.num}</span>
        <span class="cd-sign">{s.kind === 'del' ? '−' : s.kind === 'add' ? '+' : ''}</span>
        <span class="cd-t">{s.text}</span>
        {right && plus(noteLine(rows[i]))}
      </div>
    ) : (
      <div class="cd-side cd-fill" />
    )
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
        <button type="button" class="b" aria-haspopup="menu" aria-expanded={picker} onClick={() => setPicker(p => !p)} style={{ maxWidth: '100%', borderColor: picker ? 'var(--patina)' : undefined }}>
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
          <span class="sub">▾</span>
        </button>
        <span class="sub" style={{ fontSize: 12 }}>
          {files(c.files.length)} · <b class="mono" style={{ color: 'var(--green)' }}>+{add}</b> <b class="mono" style={{ color: 'var(--red)' }}>−{del}</b>
        </span>
        <span class="grow" />
        <div class="box" role="radiogroup" aria-label="Diff layout">
          {(['split', 'inline'] as const).map(l => (
            // biome-ignore lint/a11y/useSemanticElements: a segmented control, as Seg in ui.tsx
            <button type="button" key={l} class="seg" role="radio" aria-checked={layout === l} disabled={narrow && l === 'split'} title={narrow && l === 'split' ? 'Too narrow here: shown inline until the window is wider' : undefined} onClick={() => setLayout(l)}>
              {l === 'split' ? 'Side by side' : 'Inline'}
            </button>
          ))}
        </div>
        <button type="button" class="b" aria-label="Previous change" title="Previous change (p)" onClick={() => step(-1)}>
          ↑
        </button>
        <button type="button" class="b" aria-label="Next change" title="Next change (n)" onClick={() => step(1)}>
          ↓
        </button>
        {picker && (
          <div ref={menu} class="cd-menu" role="menu" aria-label="Compare against">
            <span class="cap">COMPARE AGAINST</span>
            {[
              { key: 'work', label: 'Uncommitted changes', sub: 'the working tree against HEAD', n: c.counts.work },
              ...(c.counts.branch !== null && c.main ? [{ key: 'branch', label: `${c.branch ?? 'HEAD'} against ${c.main}`, sub: `everything since it left ${c.main}, committed or not`, n: c.counts.branch }] : []),
            ].map(o => (
              <button type="button" key={o.key} class="cd-opt" role="menuitemradio" aria-checked={base === o.key} onClick={() => pick(o.key)}>
                <span class="tick">{base === o.key ? '✓' : ''}</span>
                <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <span style={{ fontWeight: 600 }}>{o.label}</span>
                  <span class="sub" style={{ fontSize: 11.5 }}>
                    {o.sub}
                  </span>
                </span>
                <span class="mono sub" style={{ fontSize: 11 }}>
                  {files(o.n)}
                </span>
              </button>
            ))}
            {c.commits.length > 0 && (
              <>
                <span class="rule" />
                <span class="cap">{c.main ? 'ONE COMMIT ON THIS BRANCH' : 'ONE COMMIT'}</span>
                {c.commits.map(x => (
                  <button type="button" key={x.sha} class="cd-opt" role="menuitemradio" aria-checked={base === x.sha} onClick={() => pick(x.sha)} style={{ alignItems: 'center', padding: '7px 10px' }}>
                    <span class="tick">{base === x.sha ? '✓' : ''}</span>
                    <span class="mono" style={{ fontSize: 11.5, color: 'var(--yellow)' }}>
                      {x.sha}
                    </span>
                    <span class="ellipsis grow">{x.subject}</span>
                    <span class="sub" style={{ fontSize: 11.5 }}>
                      {ago(x.at)}
                    </span>
                  </button>
                ))}
              </>
            )}
            <span class="rule" />
            <label class="cd-check" style={{ padding: '6px 10px', fontSize: 12.5, color: 'var(--text)' }}>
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
            {tree.map(r =>
              'dir' in r ? (
                <span key={`d:${r.dir}`} class="cd-dir">
                  <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'var(--overlay1)', strokeWidth: 2, strokeLinejoin: 'round' }}>
                    <path d="M3 6.5h6l2 2h10v10H3z" />
                  </svg>
                  {r.dir}
                </span>
              ) : (
                <FileRow key={r.file.path} f={r.file} inDir={r.inDir} on={r.file.path === path} isViewed={isViewed(r.file)} pick={() => open(r.file)} />
              ),
            )}
            <span class="cd-keys">n p next change · j k next file</span>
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
                <span class="grow" />
                <label class="cd-check">
                  <input type="checkbox" checked={openViewed} disabled={!diff.data} onChange={e => markViewed((e.target as HTMLInputElement).checked)} />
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
                    rows.map((r, i) => {
                      const key = `${r.kind}:${i}`
                      if (r.kind === 'hunk')
                        return (
                          <div key={key} class="cd-hunk" data-row={i}>
                            {r.text}
                          </div>
                        )
                      if (r.kind === 'gap')
                        return (
                          <button key={key} type="button" class="cd-gap" data-row={i} onClick={() => openGap(r.key)}>
                            ⋯ Show {r.count} unchanged {r.count === 1 ? 'line' : 'lines'}
                          </button>
                        )
                      const curCls = i === curRow ? 'cd-cur' : ''
                      const row =
                        r.kind === 'pair' ? (
                          <div class={`cd-pair ${curCls}`} data-row={i}>
                            {sideOf(r.left, i, false)}
                            {sideOf(r.right, i, true)}
                          </div>
                        ) : (
                          <div class={`cd-line ${r.line.kind === 'del' ? 'cd-del' : r.line.kind === 'add' ? 'cd-add' : ''} ${curCls}`} data-row={i}>
                            <span class="cd-n">{r.line.o ?? ''}</span>
                            <span class="cd-n">{r.line.n ?? ''}</span>
                            <span class="cd-sign" style={{ width: 16 }}>
                              {r.line.kind === 'del' ? '−' : r.line.kind === 'add' ? '+' : ''}
                            </span>
                            <span class="cd-t">{r.line.text}</span>
                            {plus(noteLine(r))}
                          </div>
                        )
                      return (
                        <div key={key}>
                          {row}
                          {isNoteRow(r) && noteForm()}
                        </div>
                      )
                    })
                  )}
                  {shownDiff?.isCut && <div class="empty">This file's diff was cut at 1 MB.</div>}
                </div>
                <div class="cd-strip" aria-hidden="true">
                  {marks.map(m => (
                    <span key={`${m.top}:${m.kind}`} style={{ top: `${m.top * 100}%`, height: `${m.height * 100}%`, background: m.kind === 'del' ? 'var(--red)' : 'var(--green)' }} />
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

function FileRow({ f, inDir, on, isViewed, pick }: { f: ChangeFile; inDir: boolean; on: boolean; isViewed: boolean; pick: () => void }) {
  const [letter, color, statusName] = statusOf(f)
  const [, name] = split(f.path)
  return (
    <button type="button" class={`cd-file ${isViewed ? 'viewed' : ''}`} aria-current={on} onClick={pick} style={{ paddingLeft: inDir ? 26 : 8 }} title={f.old ? `${f.old} → ${f.path}` : f.path}>
      <span class="ellipsis grow" style={{ textDecoration: letter === 'D' ? 'line-through' : 'none' }}>
        {isViewed ? '✓ ' : ''}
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
