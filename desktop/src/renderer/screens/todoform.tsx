import { useState } from 'preact/hooks'
import { ask, home, messageOf } from '../api.ts'
import { useOnlyOne } from '../onlyone.ts'
import { useAdjust, useSync, useWhileShown } from '../effects.ts'
import { guardLeaving } from '../leaving.ts'
import { leaveQuestion } from './draft-edit.ts'
import { type Got, send, useGot } from '../endpoints.ts'
import { keptBy } from '../unsent.ts'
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

type Written = { from: string; title: string; cat: string; type: string; note: string; root: string }
const isWritten = (w: Written): boolean => w.title.trim() !== w.from || w.note.trim() !== ''
const written = keptBy<Written>('adding the todo you wrote', isWritten)
const writtenFor = (title: string): Written | undefined => written.get(title) ?? (title ? undefined : written.findLast(isWritten)?.[1])
const askToLeave = () => ask(leaveQuestion({ edit: true, note: false, reply: false }), 'Leave', true)

export function TodoForm({ categories, types, close, todo, add }: Props) {
  const [first] = useState((): Written => {
    if (todo) return { from: '', title: todo.title, cat: todo.category, type: todo.type ?? 'none', note: todo.note, root: todo.root }
    return writtenFor(add.title) ?? { from: add.title, title: add.title, cat: 'follow-up', type: 'none', note: '', root: add.root }
  })
  const [now, setNow] = useState(first)
  const { title, cat, type, note, root } = now
  const write = (part: Partial<Written>) => {
    const next = { ...now, ...part }
    if (!todo) written.set(next.from, next)
    setNow(next)
  }
  const isEdited = !!todo && (['title', 'cat', 'type', 'note', 'root'] as const).some(k => now[k] !== first[k])
  useSync(() => {
    guardLeaving(isEdited ? askToLeave : null)
    return () => guardLeaving(null)
  }, [isEdited])
  const leave = () => (isEdited ? void askToLeave().then(yes => yes && close()) : close())
  const cancel = () => {
    if (add) written.delete(first.from)
    if (add?.title === '') add.pictures.clear()
    close()
  }
  const [error, setError] = useState('')
  const [busy, once] = useOnlyOne(todo ? `todo ${todo.id}` : `todo by hand ${first.from}`)
  useAdjust(() => {
    if (add && !busy && !written.get(first.from)) close()
  }, [busy])
  const done = useWhileShown(close)
  const known = useGot('GET /v1/repos').data?.repos ?? []
  const start: Repo = todo ? { repo: todo.repo, root: todo.root } : { repo: add.root ? (add.root.split('/').pop() ?? add.root) : 'Default folder', root: add.root }
  const repos = known.some(r => r.root === start.root) ? known : [start, ...known]
  const target = repos.find(r => r.root === root) ?? start
  const moves = !!todo && root !== todo.root
  const save = async () => {
    setError('')
    if (add) written.set(now.from, now)
    const fields = { title: title.trim(), category: categories.find(c => c === cat), type: types.find(x => x === type) ?? null, note }
    const r = todo
      ? await send('PATCH /v1/todos/{todoId}', { todoId: todo.id }, { ...fields, ...(moves ? { repo: target.repo, root: target.root } : {}) })
      : await send('POST /v1/todos', {}, { ...fields, folder: root === add.root ? add.folder : root, ...(add.pictures.images.length ? { images: numbered(add.pictures.images) } : {}) })
    const res = messageOf(r)
    if (!res.isOk) return setError(res.message)
    if (add) {
      if (written.get(now.from) === now) written.delete(now.from)
      add.added()
    }
    done()
  }
  const canSave = !add?.pictures.isAdding && !!title.trim()
  const submit = () => {
    if (canSave) void once(save)
  }
  const label = todo ? 'Edit todo' : 'Add a todo'
  const kinds = ['none', ...types]
  return (
    <Dialog
      label={label}
      close={leave}
      width="medium"
      onKeyDown={e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (e.target as HTMLElement).tagName === 'INPUT')) {
          e.preventDefault()
          submit()
        }
      }}
      footer={
        <>
          <span class="grow" />
          <Button size="big" onClick={cancel}>
            Cancel
          </Button>
          <Button kind="main" size="big" onClick={submit} disabled={busy || !canSave}>
            {busy ? (todo ? 'Saving…' : 'Adding…') : todo ? 'Save' : 'Add todo'}
          </Button>
        </>
      }
    >
      <div class="todo-form">
        <span class="lbl">Title</span>
        <div class="field">
          <input aria-label="Title" ref={autoFocus} value={title} onInput={e => write({ title: (e.target as HTMLInputElement).value })} onPaste={e => add && void add.pictures.paste(e)} />
        </div>
        <span class="lbl">Category</span>
        <div>
          <Pick label="Category" value={cat} options={categories} names={namesOf(categories)} onChange={cat => write({ cat })} />
        </div>
        <span class="lbl">Type</span>
        <div>
          <Pick label="Type" value={type} options={kinds} names={namesOf(kinds)} onChange={type => write({ type })} />
        </div>
        <span class="lbl top">Note</span>
        <PromptBox label="Note" rows={4} value={note} onChange={note => write({ note })} pictures={add?.pictures} />
        <span class="lbl">Repo</span>
        <div>
          <select class="field" aria-label="Repo" title={target.root ? home(target.root) : 'The Default folder in Settings'} value={target.root} onChange={e => write({ root: (e.target as HTMLSelectElement).value })}>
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
