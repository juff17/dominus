import { memo } from 'preact/compat'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type Agent, D, agentNow, ask, home, messageOf, opened, say } from '../api.ts'
import { useOnlyOne } from '../onlyone.ts'
import { send, urlOf } from '../endpoints.ts'
import type { Changes } from '../../../../backend/services/approvals/diffs/api.ts'
import { type DiffSource, DiffTools, FileList, FileTree, type ViewerFile, useChangesViewer } from '../changesviewer.tsx'
import { type Line, noteLine, noteText } from '../diffrows.ts'
import { splitPath as split } from '../diffview.tsx'
import { useAdjust, useSteady, useSync } from '../effects.ts'
import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { Ago, Banner, Check } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { Tone } from '../states.ts'
import { Chevron, ICON, Icon } from '../icons.tsx'
import { Empty } from '../ui.tsx'
import { nameOf } from './board.tsx'
import { keptBy } from '../unsent.ts'
import { Button } from '../button.tsx'

type ChangeFile = Changes['files'][number]
export type ChangeView = { base?: string; space: boolean }

const NO_FILES: readonly ChangeFile[] = []

const isOneCommit = ({ base }: ChangeView): boolean => Boolean(base) && base !== 'work' && base !== 'branch'

export const seenAs = (v: ChangeView) => ({ base: v.base || undefined, space: v.space || undefined })

type Note = { path: string; line: Line; text: string }
const notes = keptBy<Note>('sending your note', (n, id) => n.text.trim() !== '' && agentNow(id) !== undefined)
const noteKey = (a: Agent): string => [a.id, ...(a.formerIds ?? [])].find(id => notes.get(id)) ?? a.id

function useNote(a: Agent): [note: Note | null, set: (to: (was: Note | null) => Note | null) => void] {
  notes.useChanges()
  const latest = useRef(a)
  latest.current = a
  const now = () => notes.get(noteKey(latest.current)) ?? null
  const set = useRef((to: (was: Note | null) => Note | null) => {
    const next = to(now())
    if (next) notes.set(noteKey(latest.current), next)
    else notes.delete(noteKey(latest.current))
  }).current
  useSync(() => () => set(n => (n?.text.trim() ? n : null)), [])
  return [now(), set]
}

type TabProps = { a: Agent; list: { data: Changes | null; error: string | null; notApplicable: string | null }; view: ChangeView; setView: (v: ChangeView) => void; tick: number; reload: () => void; isShown: boolean; type: (text: string) => Promise<void>; noteBlock: string }

export const ChangesTab = memo(OpenTab, (was, now) => !was.isShown && !now.isShown)

function OpenTab({ a, list, view, setView, tick, reload, isShown, type, noteBlock }: TabProps) {
  const c = list.data
  const [picker, setPicker] = useState(false)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [note, setNote] = useNote(a)
  const [sending, once] = useOnlyOne(`note ${noteKey(a)}`)
  const [ticked, setTicked] = useState<Record<string, boolean>>({})
  const saves = useRef(new Map<string, number>())
  const isSaving = (path: string): boolean => Boolean(saves.current.get(path))
  const dropTicks = (isDropped: (path: string) => boolean) => setTicked(t => Object.fromEntries(Object.entries(t).filter(([p]) => isSaving(p) || !isDropped(p))))
  useAdjust(() => dropTicks(() => true), [list.data])
  const isViewed = (f: ChangeFile): boolean => ticked[f.path] ?? Boolean(f.viewed)
  const setViewed = (paths: string[], on: boolean, seen?: string) => {
    const count = (by: 1 | -1) => {
      for (const p of paths) saves.current.set(p, (saves.current.get(p) ?? 0) + by)
    }
    count(1)
    setTicked(t => ({ ...t, ...Object.fromEntries(paths.map(p => [p, on])) }))
    const revs = Object.fromEntries((c?.files ?? NO_FILES).filter(f => paths.includes(f.path)).map(f => [f.path, seen ?? f.rev]))
    void send('PUT /v1/agents/{agentId}/marks', { agentId: a.id }, { viewed: { paths, isOn: on, ...seenAs(view), revs } }).then(r => {
      count(-1)
      const m = messageOf(r)
      if (m.isOk) return
      say({ isOk: false, message: paths.length === 1 ? `Couldn’t mark ${split(paths[0])[1]} viewed: ${m.message}` : `Couldn’t ${on ? 'mark every file viewed' : 'untick every file'}: ${m.message}` })
      dropTicks(p => paths.includes(p))
      reload()
    })
  }
  const urlFor = ({ path, rev }: ViewerFile, full: boolean) => urlOf('GET /v1/agents/{agentId}/changes/diff', { agentId: a.id, path, ...seenAs(view), full: full || undefined, rev: rev || undefined })
  const source = useMemo<DiffSource>(() => ({ key: `${a.id}\0${view.base ?? ''}\0${c?.base ?? ''}\0${view.space}`, url: urlFor }), [a.id, c?.base, view.base, view.space])
  const v = useChangesViewer({ files: c?.files ?? NO_FILES, source, beat: tick, isViewed, setViewed: isOneCommit(view) ? null : setViewed, marks: { of: a.id, mark: (flagId, isOn) => send('PUT /v1/agents/{agentId}/marks', { agentId: a.id }, { reviewed: { flagId, isOn } }), reload }, scroller, review: c?.review, isActive: isShown })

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
  const noteOn = useSteady(async (path: string, line: Line) => {
    const isHere = note?.path === path && note.line.n === line.n
    if (note?.text.trim() && !isHere && !(await ask('Leave without sending your note?', 'Leave', true))) return
    setNote(n => ({ path, line, text: isHere && n ? n.text : '' }))
  })
  const plus = useCallback(
    (path: string, l: Line | null) =>
      l ? (
        <button type="button" class="cd-plus" aria-label={`Note to ${name} on line ${l.n}`} onClick={() => void noteOn(path, l)}>
          <Icon d={ICON.plus} size={12} width={2.2} />
        </button>
      ) : null,
    [name],
  )
  const root = c?.root
  const actions = useCallback(
    (f: ChangeFile, lineAt: () => number) => (
      <Button size="small" disabled={f.status === 'D'} title={f.status === 'D' ? 'Deleted: nothing to open' : undefined} onClick={() => void D().open.file(`${root}/${f.path}`, lineAt()).then(opened)}>
        Open in editor
      </Button>
    ),
    [root],
  )
  const sendNote = async () => {
    if (!note || !note.text.trim() || noteBlock) return
    try {
      await type(noteText(note.path, note.line.n ?? 0, note.line.text, note.text))
      say({ isOk: true, message: `Sent to ${name}` })
      setNote(n => (n === note ? null : n))
    } catch (err) {
      say({ isOk: false, message: `Couldn’t type into ${name}’s terminal: ${err instanceof Error ? err.message : String(err)}` })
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
  const noteForm = () =>
    note && (
      <div class="cd-note">
        <form
          aria-label={`Note to ${name} on line ${note.line.n}`}
          onSubmit={e => {
            e.preventDefault()
            void once(sendNote)
          }}
        >
          <div class="col near">
            <label class="lbl" for="change-note">
              Note to <b class="ink">{name}</b> · {note.path}:{note.line.n}
            </label>
            <PromptBox id="change-note" label={`Note to ${name}`} rows={2} isFocused value={note.text} onChange={text => setNote(n => n && { ...n, text })} submitOn={SubmitOn.ModEnter} onSubmit={() => void once(sendNote)} onCancel={() => setNote(() => null)} />
          </div>
          <div class="note-foot">
            <span class={`said${noteBlock ? ' in-tone' : ''}`} data-tone={Tone.Warn}>{noteBlock || 'Typed into its terminal with the file and line'}</span>
            <Button onClick={() => setNote(() => null)}>
              Cancel
            </Button>
            <Button kind="main" isSubmit disabled={sending || !note.text.trim() || Boolean(noteBlock)}>
              {sending ? 'Sending…' : `Send to ${name}`}
            </Button>
          </div>
        </form>
      </div>
    )
  const noteAt = note && { path: note.path, isAt: (r: Parameters<typeof noteLine>[0]) => noteLine(r)?.n === note.line.n, form: noteForm }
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
                    <span class="age"><Ago at={x.at} /></span>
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
      {note && !c.files.some(f => f.path === note.path) && noteForm()}
      {!c.files.length ? (
        <Empty>{base === 'work' ? 'No uncommitted changes.' : base === 'branch' ? `No changes on ${c.branch ?? 'HEAD'} since it left ${c.main}.` : `No changes in ${base}.`}</Empty>
      ) : (
        <div class="cd-frame">
          <FileTree v={v} />
          <div ref={setScroller} class="cd-list" data-testid="diff-body">
            <div ref={v.setBox} class="cd-list-in">
              <FileList v={v} line={{ plus, note: noteAt }} actions={actions} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
