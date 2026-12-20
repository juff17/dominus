import { useState } from 'preact/hooks'
import { call, enc, home, messageOf, useApi } from '../api.ts'
import { ICON, Icon, type Pasted, Pick, Scrim, Thumbs, autoFocus } from '../ui.tsx'

export type Editable = { id: string; title: string; category: string; type: string | null; note: string; root: string; repo: string }
type Repo = { repo: string; root: string }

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
  const known = useApi<{ repos: Repo[] }>('/v1/repos').data?.repos ?? []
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
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (e.target as HTMLElement).tagName === 'INPUT')) {
            e.preventDefault()
            void save()
          }
        }}
      >
        <header>
          <h2 style={{ fontSize: 'var(--text-lg)', flex: 1 }}>{label}</h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            <Icon d={ICON.close} size={14} width={2.2} />
          </button>
        </header>
        <div style={{ display: 'grid', gridTemplateColumns: '90px minmax(0, 1fr)', gap: '14px 16px', alignItems: 'center', padding: '18px 20px', overflow: 'auto' }}>
          <span class="lbl">Title</span>
          <div class="field" style={{ height: 34 }}>
            <input aria-label="Title" ref={autoFocus} value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} onPaste={e => add && void add.paste(e)} style={{ fontSize: 'var(--text-md)' }} />
          </div>
          <span class="lbl">Category</span>
          <div>
            <Pick label="Category" value={cat} options={categories} onChange={setCat} />
          </div>
          <span class="lbl">Type</span>
          <div>
            <Pick label="Type" value={type} options={['none', ...types]} onChange={setType} />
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
                <button type="button" key={r.root} aria-pressed={on} title={r.root ? home(r.root) : "Settings' Default folder"} onClick={() => setRoot(r.root)} class="mono" style={{ height: 26, padding: '0 9px', borderRadius: 'var(--radius-pill)', border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`, background: on ? 'var(--accent-fill)' : 'transparent', color: on ? 'var(--accent)' : 'var(--fg)', fontSize: 'var(--text-sm)' }}>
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
          <p role="alert" style={{ margin: '0 20px 14px', color: 'var(--danger)' }}>
            {error}
          </p>
        )}
        <footer>
          {add && (
            <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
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
