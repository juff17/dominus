import { useState } from 'preact/hooks'
import { home, messageOf } from '../api.ts'
import { type Got, send, useGot } from '../endpoints.ts'
import { PromptBox } from '../dictation/promptbox.tsx'
import { Banner, Dialog } from '../parts.tsx'
import { Tone } from '../states.ts'
import { Pick, type Pictures, autoFocus, numbered } from '../ui.tsx'
import { Button } from '../button.tsx'

export type Editable = { id: string; title: string; category: string; type: string | null; note: string; root: string; repo: string }
type Repo = Got<'GET /v1/repos'>['repos'][number]

export const typeName = (t: string): string => t.charAt(0).toUpperCase() + t.slice(1)
const namesOf = (all: readonly string[]): Record<string, string> => Object.fromEntries(all.map(x => [x, typeName(x)]))

type AddFrom = { title: string; root: string; folder: string; pictures: Pictures; added: () => void }

type Props = Pick<Got<'GET /v1/todos'>, 'categories' | 'types'> & { close: () => void } & ({ todo: Editable; add?: undefined } | { add: AddFrom; todo?: undefined })

export function TodoForm({ categories, types, close, todo, add }: Props) {
  const [title, setTitle] = useState(todo?.title ?? add?.title ?? '')
  const [cat, setCat] = useState(todo?.category ?? 'follow-up')
  const [type, setType] = useState<string>(todo?.type ?? 'none')
  const [note, setNote] = useState(todo?.note ?? '')
  const [root, setRoot] = useState(todo?.root ?? add?.root ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const known = useGot('GET /v1/repos').data?.repos ?? []
  const start: Repo = todo ? { repo: todo.repo, root: todo.root } : { repo: add.root ? (add.root.split('/').pop() ?? add.root) : 'Default folder', root: add.root }
  const repos = known.some(r => r.root === start.root) ? known : [start, ...known]
  const target = repos.find(r => r.root === root) ?? start
  const moves = !!todo && root !== todo.root
  const save = async () => {
    if (!title.trim() || busy || add?.pictures.isAdding) return
    setBusy(true)
    setError('')
    const fields = { title: title.trim(), category: categories.find(c => c === cat), type: types.find(x => x === type) ?? null, note }
    const r = todo
      ? await send('PATCH /v1/todos/{todoId}', { todoId: todo.id }, { ...fields, ...(moves ? { repo: target.repo, root: target.root } : {}) })
      : await send('POST /v1/todos', {}, { ...fields, folder: root === add.root ? add.folder : root, ...(add.pictures.images.length ? { images: numbered(add.pictures.images) } : {}) })
    setBusy(false)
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
          <span class="grow" />
          <Button size="big" onClick={close}>
            Cancel
          </Button>
          <Button kind="main" size="big" onClick={() => void save()} disabled={busy || add?.pictures.isAdding || !title.trim()}>
            {busy ? (todo ? 'Saving…' : 'Adding…') : todo ? 'Save' : 'Add todo'}
          </Button>
        </>
      }
    >
      <div class="todo-form">
        <span class="lbl">Title</span>
        <div class="field">
          <input aria-label="Title" ref={autoFocus} value={title} onInput={e => setTitle((e.target as HTMLInputElement).value)} onPaste={e => add && void add.pictures.paste(e)} />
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
        <PromptBox label="Note" rows={4} value={note} onChange={setNote} pictures={add?.pictures} />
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
