import { useState } from 'preact/hooks'
import { home, messageOf, useApi } from '../api.ts'
import { type Got, send } from '../endpoints.ts'
import { Banner, Dialog } from '../parts.tsx'
import { Tone } from '../states.ts'
import { type Pasted, Pick, Thumbs, autoFocus } from '../ui.tsx'
import { Button } from '../button.tsx'

export type Editable = { id: string; title: string; category: string; type: string | null; note: string; root: string; repo: string }
type Repo = { repo: string; root: string }

export const typeName = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1)
const namesOf = (all: readonly string[]): Record<string, string> => Object.fromEntries(all.map(x => [x, typeName(x)]))

type AddFrom = { title: string; root: string; folder: string; images: readonly Pasted[]; paste: (e: ClipboardEvent) => Promise<unknown>; remove: (n: number) => void; added: () => void }

type Props = Pick<Got<'GET /v1/todos'>, 'categories' | 'types'> & { close: () => void; saved: () => void } & ({ todo: Editable; add?: undefined } | { add: AddFrom; todo?: undefined })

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
    const fields = { title: title.trim(), category: categories.find(c => c === cat), type: types.find(x => x === type) ?? null, note }
    const r = todo
      ? await send('PATCH /v1/todos/{todoId}', { todoId: todo.id }, { ...fields, ...(moves ? { repo: target.repo, root: target.root } : {}) })
      : await send('POST /v1/todos', {}, { ...fields, folder: root === add.root ? add.folder : root, ...(add.images.length ? { images: add.images.map(({ path }, i) => ({ n: i + 1, path })) } : {}) })
    setBusy(false)
    saved()
    const res = messageOf(r)
    if (!res.isOk) return setError(res.message)
    add?.added()
    close()
  }
  const label = todo ? 'Edit todo' : 'Add a todo'
  const kinds = ['none', ...types]
  return (
    <Dialog
      label={label}
      close={close}
      width="medium"
      onKeyDown={e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (e.target as HTMLElement).tagName === 'INPUT')) {
          e.preventDefault()
          void save()
        }
      }}
      footer={
        <>
          {add && !add.images.length && <span class="sub todo-hint">Paste images to attach them</span>}
          <span class="grow" />
          <Button size="big" onClick={close}>
            Cancel
          </Button>
          <Button kind="main" size="big" onClick={() => void save()} disabled={busy || !title.trim()}>
            {busy ? (todo ? 'Saving…' : 'Adding…') : todo ? 'Save' : 'Add todo'}
          </Button>
        </>
      }
    >
      <div class="todo-form">
        <span class="lbl">Title</span>
        <div class="field">
          <input aria-label="Title" ref={autoFocus} value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} onPaste={e => add && void add.paste(e)} />
        </div>
        <span class="lbl">Category</span>
        <div>
          <Pick label="Category" value={cat} options={categories} names={namesOf(categories)} onChange={setCat} />
        </div>
        <span class="lbl">Type</span>
        <div>
          <Pick label="Type" value={type} options={kinds} names={namesOf(kinds)} onChange={setType} />
        </div>
        <span class="lbl top">Note</span>
        <textarea aria-label="Note" class="textarea" rows={4} value={note} onInput={e => setNote((e.target as HTMLTextAreaElement).value)} onPaste={e => add && void add.paste(e)} />
        <span class="lbl">Repo</span>
        <div>
          <select class="field" aria-label="Repo" title={target.root ? home(target.root) : 'The Default folder in Settings'} value={target.root} onChange={e => setRoot((e.target as HTMLSelectElement).value)}>
            {repos.map(r => (
              <option key={r.root} value={r.root}>
                {r.repo}
              </option>
            ))}
          </select>
        </div>
        {add && add.images.length > 0 && (
          <>
            <span class="lbl">Images</span>
            <Thumbs images={add.images} remove={add.remove} />
          </>
        )}
      </div>
      {moves && (
        <Banner tone={Tone.Warn} role="status">
          Moving it to {target.repo} puts it on that repo’s main checkout and drops its branch, worktree and Claude session.
        </Banner>
      )}
      {error && (
        <Banner tone={Tone.Danger} role="alert">
          {error}
        </Banner>
      )}
    </Dialog>
  )
}
