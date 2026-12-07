// A todo's own form: adding one by hand with every field, or editing an open
// one. What dominusd refuses (an empty title, a todo removed meanwhile) is said
// in the form, which stays open, so nothing typed is lost.

import { useState } from 'preact/hooks'
import { call, enc, home, messageOf, useApi } from '../api.ts'
import { ICON, Icon, type Pasted, Scrim, Seg, Thumbs, autoFocus } from '../ui.tsx'

export type Editable = { id: string; title: string; category: string; type: string | null; note: string; root: string; repo: string }
type Repo = { repo: string; root: string }

// What it adds to: `root` is the repo the screen picked for "This repo"
// ('' for Settings' Default folder), and `folder` the agent's own folder in
// it, sent while that repo stays chosen so the todo keeps its branch and
// worktree. The images are the ones pasted on the screen, which go with it;
// `added` clears them and the screen's text once it's saved.
export type AddFrom = { title: string; root: string; folder: string; images: readonly Pasted[]; paste: (e: ClipboardEvent) => Promise<unknown>; remove: (n: number) => void; added: () => void }

type Props = { categories: readonly string[]; types: readonly string[]; close: () => void; saved: () => void } & ({ todo: Editable; add?: undefined } | { add: AddFrom; todo?: undefined })

export function TodoForm({ categories, types, close, saved, todo, add }: Props) {
  const [title, setTitle] = useState(todo?.title ?? add?.title ?? '')
  const [cat, setCat] = useState(todo?.category ?? 'follow-up')
  const [type, setType] = useState<string>(todo?.type ?? 'none')
  const [note, setNote] = useState(todo?.note ?? '')
  const [root, setRoot] = useState(todo?.root ?? add?.root ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const known = useApi<{ repos: Repo[] }>('/v1/todos/repos').data?.repos ?? []
  // Where it is now (a todo with no repo, or one whose repo has gone) and
  // the screen's own folder are offered too, so the default is always one.
  const start: Repo = todo ? { repo: todo.repo, root: todo.root } : { repo: add.root ? (add.root.split('/').pop() ?? add.root) : 'Default folder', root: add.root }
  const repos = known.some(r => r.root === start.root) ? known : [start, ...known]
  const target = repos.find(r => r.root === root) ?? start
  const moves = !!todo && root !== todo.root
  const save = async () => {
    if (!title.trim() || busy) return
    setBusy(true)
    setError('')
    const fields = { title: title.trim(), category: cat, note }
    const r = todo
      ? await call('PATCH', `/v1/todos/${enc(todo.id)}`, { ...fields, type: type === 'none' ? null : type, ...(moves ? { repo: target.repo, root: target.root } : {}) })
      : await call('POST', '/v1/todos', { ...fields, ...(type === 'none' ? {} : { type }), folder: root === add.root ? add.folder : root, ...(add.images.length ? { images: add.images.map(({ path }, i) => ({ n: i + 1, path })) } : {}) })
    setBusy(false)
    // The list is read again either way: a todo removed meanwhile leaves it.
    saved()
    const res = messageOf(r)
    if (!res.isOk) return setError(res.message)
    add?.added()
    close()
  }
  const label = todo ? 'Edit todo' : 'Add a todo'
  return (
    <>
      <Scrim close={close} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        class="dialog"
        style={{ top: '50%', transform: 'translate(-50%, -50%)', width: 'min(640px, 92vw)', maxHeight: '92vh' }}
        // Enter in the title saves, as Ctrl+Enter does anywhere: the note
        // takes Enter for its own lines.
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (e.target as HTMLElement).tagName === 'INPUT')) {
            e.preventDefault()
            void save()
          }
        }}
      >
        <header>
          <h2 style={{ fontSize: 16, flex: 1 }}>{label}</h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <div style={{ display: 'grid', gridTemplateColumns: '90px minmax(0, 1fr)', gap: '14px 16px', alignItems: 'center', padding: '18px 20px', overflow: 'auto' }}>
          <span class="lbl">Title</span>
          <div class="field" style={{ height: 34 }}>
            <input aria-label="Title" ref={autoFocus} value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} onPaste={e => add && void add.paste(e)} style={{ fontSize: 13 }} />
          </div>
          <span class="lbl">Category</span>
          <div>
            <Seg label="Category" value={cat} options={categories} onChange={setCat} />
          </div>
          <span class="lbl">Type</span>
          <div>
            <Seg label="Type" value={type} options={['none', ...types]} onChange={setType} />
          </div>
          <span class="lbl" style={{ alignSelf: 'start', paddingTop: 10 }}>
            Note
          </span>
          <textarea aria-label="Note" class="textarea" rows={4} value={note} onInput={e => setNote((e.target as HTMLTextAreaElement).value)} onPaste={e => add && void add.paste(e)} />
          <span class="lbl" style={{ alignSelf: 'start', paddingTop: 4 }}>
            Repo
          </span>
          <fieldset aria-label="Repo" style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: 0, padding: 0, border: 0, minWidth: 0 }}>
            {repos.map(r => {
              const on = r.root === target.root
              return (
                <button type="button" key={r.root} aria-pressed={on} title={r.root ? home(r.root) : "Settings' Default folder"} onClick={() => setRoot(r.root)} class="mono" style={{ height: 26, padding: '0 9px', borderRadius: 999, border: `1px solid ${on ? 'var(--patina)' : 'var(--surface1)'}`, background: on ? 'rgba(95, 204, 169, 0.14)' : 'transparent', color: on ? 'var(--patina)' : 'var(--text)', fontSize: 11.5 }}>
                  {r.repo}
                </button>
              )
            })}
          </fieldset>
          {add && add.images.length > 0 && (
            <>
              <span class="lbl">Images</span>
              <Thumbs images={add.images} remove={add.remove} />
            </>
          )}
        </div>
        {moves && (
          <p class="banner" role="note" style={{ margin: '0 20px 14px' }}>
            Moving it to {target.repo} puts it on that repo's main checkout and drops its branch, worktree and Claude session.
          </p>
        )}
        {error && (
          <p role="alert" style={{ margin: '0 20px 14px', color: 'var(--red)' }}>
            {error}
          </p>
        )}
        <footer>
          {add && (
            <span class="sub" style={{ fontSize: 11.5 }}>
              images paste in
            </span>
          )}
          <span class="grow" />
          <button type="button" class="b b-line b-big" onClick={close}>
            Cancel
          </button>
          <button type="button" class="b b-fill b-big" onClick={() => void save()} disabled={busy || !title.trim()}>
            {busy ? 'Saving…' : todo ? 'Save' : 'Add todo'}
          </button>
        </footer>
      </div>
    </>
  )
}
