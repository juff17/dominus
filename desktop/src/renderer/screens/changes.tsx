import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type Agent, D, ago, call, enc, home, messageOf, opened, say } from '../api.ts'
import { type DiffSource, DiffTools, FileList, FileTree, useChangesViewer } from '../changesviewer.tsx'
import { type InlineRow, type Line, type SplitRow, noteLine, noteText } from '../diffrows.ts'
import { splitPath as split } from '../diffview.tsx'
import type { FileReview, Review } from '../flags.ts'
import { Chevron, Empty, autoFocus } from '../ui.tsx'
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
export type ChangeView = { base?: string; space: boolean }

const NO_FILES: readonly ChangeFile[] = []

export const changesPath = (id: string, v: ChangeView): string => `/v1/agents/${enc(id)}/changes?${new URLSearchParams({ ...(v.base ? { base: v.base } : {}), ...(v.space ? { space: 'true' } : {}) })}`

export function ChangesTab({ a, list, view, setView, tick, reload, isShown, type, noteBlock }: { a: Agent; list: { data: Changes | null; error: string | null; notApplicable: string | null }; view: ChangeView; setView: (v: ChangeView) => void; tick: number; reload: () => void; isShown: boolean; type: (text: string) => Promise<void>; noteBlock: string }) {
  const c = list.data
  const [picker, setPicker] = useState(false)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [note, setNote] = useState<{ path: string; line: Line; text: string } | null>(null)
  const [sending, setSending] = useState(false)
  const [ticked, setTicked] = useState<Record<string, boolean>>({})
  useEffect(() => setTicked({}), [list.data])
  const isViewed = (f: ChangeFile): boolean => ticked[f.path] ?? Boolean(f.viewed)
  const setViewed = (paths: string[], on: boolean) => {
    setTicked(t => ({ ...t, ...Object.fromEntries(paths.map(p => [p, on])) }))
    void call('PUT', `/v1/agents/${enc(a.id)}/changes/viewed`, { ...(paths.length === 1 ? { path: paths[0] } : { paths }), viewed: on, ...(view.base ? { base: view.base } : {}) }).then(r => {
      const m = messageOf(r)
      if (!m.isOk) {
        say({ isOk: false, message: paths.length === 1 ? `Couldn't mark ${split(paths[0])[1]} viewed: ${m.message}` : `Couldn't ${on ? 'mark every file viewed' : 'untick every file'}: ${m.message}` })
        setTicked(t => Object.fromEntries(Object.entries(t).filter(([p]) => !paths.includes(p))))
      }
      reload()
    })
  }
  const query = (path: string, full: boolean) => new URLSearchParams({ path, ...(view.base ? { base: view.base } : {}), ...(view.space ? { space: 'true' } : {}), ...(full ? { full: 'true' } : {}) })
  const source = useMemo<DiffSource>(() => ({ key: `${view.base ?? ''}\0${c?.base ?? ''}\0${view.space}`, url: (path, full) => `/v1/agents/${enc(a.id)}/changes/diff?${query(path, full)}`, deps: [a.cmd, a.state, tick] }), [a.id, c?.base, view.base, view.space, a.cmd, a.state, tick])
  const v = useChangesViewer({ files: c?.files ?? NO_FILES, source, isViewed, setViewed, marks: { of: `/v1/agents/${enc(a.id)}`, reload }, scroller, review: c?.review, isActive: isShown })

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
  const pick = (b: string) => {
    setView({ ...view, base: b })
    setPicker(false)
  }
  const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`
  const plus = (path: string, l: Line | null) =>
    l ? (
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
  const isNoteRow = (path: string, r: SplitRow | InlineRow) => note !== null && note.path === path && noteLine(r)?.n === note.line.n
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
        <DiffTools v={v} />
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
      {!c.files.length ? (
        <Empty>No changes against {label}.</Empty>
      ) : (
        <div class="cd-frame">
          <FileTree v={v} />
          <div ref={setScroller} class="cd-list" data-testid="diff-body">
            <div ref={v.setBox} class="cd-list-in">
              <FileList
                v={v}
                line={{ plus, after: (path, r) => isNoteRow(path, r) && noteForm() }}
                actions={(f, lineAt) => (
                  <button type="button" class="b" disabled={f.status === 'D'} title={f.status === 'D' ? 'Deleted: nothing to open' : undefined} onClick={() => void D().open.file(`${c.root}/${f.path}`, lineAt()).then(opened)}>
                    Open in editor
                  </button>
                )}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
