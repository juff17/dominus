import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type Agent, D, ago, call, enc, home, messageOf, opened, say } from '../api.ts'
import { type DiffSource, DiffTools, FileList, FileTree, type ViewerFile, useChangesViewer } from '../changesviewer.tsx'
import { type InlineRow, type Line, type SplitRow, noteLine, noteText } from '../diffrows.ts'
import { splitPath as split } from '../diffview.tsx'
import { useAdjust } from '../effects.ts'
import type { FileReview, Review } from '../flags.ts'
import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { Banner, Check } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { Tone } from '../states.ts'
import { Chevron, ICON, Icon } from '../icons.tsx'
import { Empty } from '../ui.tsx'
import { nameOf } from './board.tsx'
import { Button } from '../button.tsx'

export type ChangeFile = { path: string; old?: string; status: string; untracked?: boolean; add?: number; del?: number; binary?: boolean; viewed?: boolean; rev?: string; review?: FileReview }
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
  const saves = useRef(new Map<string, number>())
  const isSaving = (path: string): boolean => Boolean(saves.current.get(path))
  const dropTicks = (isDropped: (path: string) => boolean) => setTicked(t => Object.fromEntries(Object.entries(t).filter(([p]) => isSaving(p) || !isDropped(p))))
  useAdjust(() => dropTicks(() => true), [list.data])
  const isViewed = (f: ChangeFile): boolean => ticked[f.path] ?? Boolean(f.viewed)
  const setViewed = (paths: string[], on: boolean) => {
    const count = (by: 1 | -1) => {
      for (const p of paths) saves.current.set(p, (saves.current.get(p) ?? 0) + by)
    }
    count(1)
    setTicked(t => ({ ...t, ...Object.fromEntries(paths.map(p => [p, on])) }))
    void call('PUT', `/v1/agents/${enc(a.id)}/changes/viewed`, { ...(paths.length === 1 ? { path: paths[0] } : { paths }), viewed: on, ...(view.base ? { base: view.base } : {}) }).then(r => {
      count(-1)
      const m = messageOf(r)
      if (!m.isOk) {
        say({ isOk: false, message: paths.length === 1 ? `Couldn’t mark ${split(paths[0])[1]} viewed: ${m.message}` : `Couldn’t ${on ? 'mark every file viewed' : 'untick every file'}: ${m.message}` })
        dropTicks(p => paths.includes(p))
      }
      reload()
    })
  }
  const query = ({ path, rev }: ViewerFile, full: boolean) => new URLSearchParams({ path, ...(view.base ? { base: view.base } : {}), ...(view.space ? { space: 'true' } : {}), ...(full ? { full: 'true' } : {}), ...(rev ? { rev } : {}) })
  const source = useMemo<DiffSource>(() => ({ key: `${a.id}\0${view.base ?? ''}\0${c?.base ?? ''}\0${view.space}`, url: (f, full) => `/v1/agents/${enc(a.id)}/changes/diff?${query(f, full)}`, beat: tick }), [a.id, c?.base, view.base, view.space, tick])
  const v = useChangesViewer({ files: c?.files ?? NO_FILES, source, isViewed, setViewed, marks: { of: `/v1/agents/${enc(a.id)}`, reload }, scroller, review: c?.review, isActive: isShown })

  const menu = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!picker) return
    const away = (e: MouseEvent) => !menu.current?.contains(e.target as Node) && !toggle.current?.contains(e.target as Node) && setPicker(false)
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setPicker(false)
    }
    window.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', esc, true)
    }
  }, [picker])

  const name = nameOf(a)
  const sendNote = async () => {
    if (!note || !note.text.trim() || sending || noteBlock) return
    setSending(true)
    try {
      await type(noteText(note.path, note.line.n ?? 0, note.line.text, note.text))
      say({ isOk: true, message: `Sent to ${name}` })
      setNote(n => (n === note ? null : n))
    } catch (err) {
      say({ isOk: false, message: `Couldn’t type into ${name}’s terminal: ${err instanceof Error ? err.message : String(err)}` })
    } finally {
      setSending(false)
    }
  }

  if (list.notApplicable) return isShown ? <Empty>{home(list.notApplicable)}</Empty> : null
  if (!c) return !isShown ? null : list.error ? <ReadError what="the changes" why={list.error} /> : <Empty>Reading the changes…</Empty>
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
        <Icon d={ICON.plus} size={12} width={2.2} />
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
          <div class="col near">
            <label class="lbl" for="change-note">
              Note to <b class="ink">{name}</b> · {note.path}:{note.line.n}
            </label>
            <PromptBox id="change-note" label={`Note to ${name}`} rows={2} isFocused value={note.text} onChange={text => setNote(n => n && { ...n, text })} submitOn={SubmitOn.ModEnter} onSubmit={() => void sendNote()} onCancel={() => setNote(null)} />
          </div>
          <div class="note-foot">
            <span class={`said${noteBlock ? ' in-tone' : ''}`} data-tone={Tone.Warn}>{noteBlock || 'Typed into its terminal with the file and line'}</span>
            <Button onClick={() => setNote(null)}>
              Cancel
            </Button>
            <Button kind="main" isSubmit disabled={sending || !note.text.trim() || Boolean(noteBlock)}>
              {sending ? 'Sending…' : `Send to ${name}`}
            </Button>
          </div>
        </form>
      </div>
    )
  const isNoteRow = (path: string, r: SplitRow | InlineRow) => note !== null && note.path === path && noteLine(r)?.n === note.line.n
  return (
    <div class="cd" hidden={!isShown} data-testid="changes">
      <div class="cd-bar">
        <Button ref={toggle} class="base-pick" aria-haspopup="menu" aria-expanded={picker} onClick={() => setPicker(p => !p)}>
          <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" class="drawn">
            <circle cx="6" cy="6" r="2.5" />
            <circle cx="6" cy="18" r="2.5" />
            <circle cx="18" cy="8" r="2.5" />
            <path d="M6 8.5v7M18 10.5c0 4-6 3-11 6" />
          </svg>
          <span class="sub">Compare</span>{' '}
          <b class="ellipsis">
            {label}
          </b>{' '}
          <Chevron />
        </Button>
        <DiffTools v={v} />
        {picker && (
          <div ref={menu} class="menu cd-menu" role="menu" aria-label="Compare against">
            <span class="cap">Compare against</span>
            {[
              { key: 'work', label: 'Uncommitted changes', sub: 'the working tree against HEAD', n: c.counts.work },
              ...(c.counts.branch !== null && c.main ? [{ key: 'branch', label: `${c.branch ?? 'HEAD'} against ${c.main}`, sub: `everything since it left ${c.main}, committed or not`, n: c.counts.branch }] : []),
            ].map(o => (
              <button type="button" key={o.key} class="menu-opt" role="menuitemradio" aria-checked={base === o.key} onClick={() => pick(o.key)}>
                <span class="menu-two">
                  <span class="ellipsis">{o.label}</span>
                  <span class="sub ellipsis">{o.sub}</span>
                </span>
                <span class="sub">{files(o.n)}</span>
              </button>
            ))}
            {c.commits.length > 0 && (
              <>
                <span class="rule" />
                <span class="cap">{c.main ? 'One commit on this branch' : 'One commit'}</span>
                {c.commits.map(x => (
                  <button type="button" key={x.sha} class="menu-opt" role="menuitemradio" aria-checked={base === x.sha} onClick={() => pick(x.sha)}>
                    <span class="cd-sha">{x.sha}</span>
                    <span class="ellipsis grow">{x.subject}</span>
                    <span class="age">{ago(x.at)}</span>
                  </button>
                ))}
              </>
            )}
            <span class="rule" />
            <Check on={view.space} onChange={space => setView({ ...view, space })}>
              Ignore whitespace
            </Check>
          </div>
        )}
      </div>

      {list.error && (
        <Banner tone={Tone.Danger} role="alert">
          Couldn’t read the changes: {list.error}. What’s shown may be out of date.
        </Banner>
      )}
      {!c.files.length ? (
        <Empty>{base === 'work' ? 'No uncommitted changes.' : base === 'branch' ? `No changes on ${c.branch ?? 'HEAD'} since it left ${c.main}.` : `No changes in ${base}.`}</Empty>
      ) : (
        <div class="cd-frame">
          <FileTree v={v} />
          <div ref={setScroller} class="cd-list" data-testid="diff-body">
            <div ref={v.setBox} class="cd-list-in">
              <FileList
                v={v}
                line={{ plus, after: (path, r) => isNoteRow(path, r) && noteForm() }}
                actions={(f, lineAt) => (
                  <Button size="small" disabled={f.status === 'D'} title={f.status === 'D' ? 'Deleted: nothing to open' : undefined} onClick={() => void D().open.file(`${c.root}/${f.path}`, lineAt()).then(opened)}>
                    Open in editor
                  </Button>
                )}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
