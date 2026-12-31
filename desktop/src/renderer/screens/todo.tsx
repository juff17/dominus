import { useState } from 'preact/hooks'
import { type Agent, ago, ask, onlyOne, openAgent, useLive, useNav, useOnce } from '../api.ts'
import { timeOf } from '../clock.ts'
import { useWhileShown } from '../effects.ts'
import { type Got, actOn, send, useGotCurrent, useSettings } from '../endpoints.ts'
import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { Check, Pill, RowBox, Tag } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { STATE, Tone } from '../states.ts'
import { Chevron, Glyph, ICON } from '../icons.tsx'
import { Empty, ImageFor, Pick, Seg, numbered, usePasted } from '../ui.tsx'
import { PopPageButton } from './popout.tsx'
import { type Editable, TodoForm, typeName } from './todoform.tsx'
import { Button } from '../button.tsx'
import { PageTools } from '../pagetools.tsx'

type Todo = Got<'GET /v1/todos'>['todos'][number]
const handedTo = (t: { handoff: Todo['handoff'] }, agents: readonly Agent[]): Agent | undefined => {
  const id = t.handoff?.agentId
  return id ? agents.find(a => a.id === id) : undefined
}
const startOfDay = (now = Date.now()) => new Date(now).setHours(0, 0, 0, 0)

export const TodoPlace = { Worktree: 'worktree', Branch: 'branch' } as const
export type TodoPlace = (typeof TodoPlace)[keyof typeof TodoPlace]
export const GroupBy = { Category: 'category', Repo: 'repo' } as const
export type GroupBy = (typeof GroupBy)[keyof typeof GroupBy]
export function TodoScreen() {
  const { snapshot } = useLive()
  const { route, lastAgent } = useNav()
  const { data, error, confirmed } = useGotCurrent('GET /v1/todos')
  const [busy, once] = useOnce()
  const [by, setBy] = useState<GroupBy>('category')
  const [text, setText] = useState('')
  const pictures = usePasted(ImageFor.Todo)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [where, setWhere] = useState<TodoPlace | null>(null)
  const [filing, addOnce] = useOnce()
  const settings = useSettings().data
  const handoffWhere = settings?.sections.flatMap(x => x.rows).find(r => r.key === 'todo.handoff.branch')?.value === 'branch' ? 'branch' : 'worktree'
  const [showDone, setShowDone] = useState(false)
  const [form, setForm] = useState<'add' | Editable | null>(null)
  const [opening, setOpening] = useState('')
  const answered = useWhileShown((t: Editable | undefined) => {
    setOpening('')
    if (t) setForm(t)
  })
  if (!data) return error ? <ReadError what="the list" why={error} /> : <Empty>Reading the list…</Empty>
  const here = snapshot?.agents.find(a => a.id === (route.agentId ?? lastAgent))?.cwd ?? snapshot?.agents.find(a => !a.isWatcher)?.cwd ?? ''
  const holds = (t: Todo) => t.root && (here === t.root || (t.repo !== 'none' && here.startsWith(`${t.root}/`)))
  const hereRoot = data.todos.filter(holds).map(t => t.root).sort((x, y) => y.length - x.length)[0] ?? here
  const open = data.todos.filter(t => !t.doneAt)
  const doneToday = data.todos.filter(t => t.doneAt && t.doneAt >= startOfDay())
  const groups = new Map<string, Todo[]>()
  for (const t of open) {
    const g = t.filing ? 'filing' : by === GroupBy.Category ? t.category : t.repo
    groups.set(g, [...(groups.get(g) ?? []), t])
  }
  const names: readonly string[] = data.categories
  const order = [...groups.keys()].sort((a, b) => (a === 'filing' ? -1 : b === 'filing' ? 1 : by === GroupBy.Category ? names.indexOf(a) - names.indexOf(b) : a.localeCompare(b)))
  const folder = here
  const fileIt = () =>
    addOnce(async () => {
      const res = await actOn('POST /v1/todos/file', {}, { text, folder, images: numbered(pictures.images) })
      if (res.isOk) {
        setText('')
        pictures.clear()
      }
    })
  const file = () => {
    if (text.trim() && !pictures.isAdding) void fileIt()
  }
  const chosen = open.filter(t => sel.has(t.id))
  const handOff = async () => {
    const roots = new Map<string, string[]>()
    for (const t of chosen) roots.set(t.root, [...(roots.get(t.root) ?? []), t.id])
    await once(async () => {
      const began = Date.now()
      for (const [root, ids] of roots) await actOn('POST /v1/todos/handoff', {}, { todoIds: ids, folder: root, ...(where ? { inWorktree: where === TodoPlace.Worktree } : {}) })
      const now = await send('GET /v1/todos')
      const went = (id: string) => (now.body?.todos?.find(t => t.id === id)?.handoff?.at ?? 0) >= began
      setSel(s => new Set([...s].filter(id => !went(id))))
    })
  }
  const edit = async (id: string) => {
    setOpening(id)
    answered((await confirmed())?.todos.find(t => t.id === id))
  }
  const drop = async (t: Todo) => {
    if (await ask(`Discard “${t.title}”? It isn’t filed yet, so this deletes it.`, 'Discard', true)) await onlyOne(`drop:${t.id}`, () => actOn('DELETE /v1/todos/{todoId}', { todoId: t.id, ifFiling: true }))
  }
  const toggle = (id: string, on: boolean) => setSel(s => (on ? new Set([...s, id]) : new Set([...s].filter(x => x !== id))))
  const item = (t: Todo) => {
    const on = sel.has(t.id)
    const agent = handedTo(t, snapshot?.agents ?? [])
    const meta = t.filing === 'filing' ? `Claude is filing this, since ${timeOf(t.createdAt)}` : t.filing === 'failed' ? `filing failed: ${t.filingError ?? 'no reason given'}` : t.handoff ? `handed to ${t.handoff.name} ${t.handoff.where === 'bg' ? 'in the background' : 'in a tab'} ${ago(t.handoff.at)} ago` : `added by ${t.by === 'you' ? 'you' : 'Claude'} ${ago(t.createdAt)} ago${t.branch ? ` on ${t.branch}` : ''}`
    return (
      <div key={t.id} class={`card item todo-item${on ? ' sel' : ''}`} data-todo={t.id} aria-current={t.id === route.id ? 'true' : undefined}>
        <Check label={`Select ${t.title}`} disabled={!!t.filing} on={on} onChange={x => toggle(t.id, x)} />
        <div class="todo-text">
          <span class="todo-top">
            <b>{t.title}</b>
            {t.type && <Tag>{typeName(t.type)}</Tag>}
            <Tag>{t.repo}</Tag>
            {t.images?.length ? <Tag>{t.images.length === 1 ? '1 image' : `${t.images.length} images`}</Tag> : null}
          </span>
          {t.note && <span class="sub">{t.note}</span>}
          <span class="todo-meta in-tone" data-tone={t.filing === 'failed' ? Tone.Danger : t.filing || t.handoff ? Tone.Info : Tone.Quiet}>
            {meta}
          </span>
        </div>
        <span class="todo-acts">
          {t.filing === 'failed' && (
            <Button size="small" onClick={() => void onlyOne(`retry:${t.id}`, () => actOn('POST /v1/todos/{todoId}/retry', { todoId: t.id }))}>
              Try again
            </Button>
          )}
          {t.filing && (
            <Button size="small" onClick={() => void drop(t)}>
              Discard
            </Button>
          )}
          {!t.filing && agent && (
            <Button size="small" onClick={() => openAgent(agent)}>
              Go to session
            </Button>
          )}
          {!t.filing && (
            <Button size="small" disabled={opening === t.id} onClick={() => void edit(t.id)}>
              {opening === t.id ? 'Opening…' : 'Edit'}
            </Button>
          )}
          {!t.filing && (
            <Button size="small" onClick={() => void actOn('PATCH /v1/todos/{todoId}', { todoId: t.id }, { isDone: true })}>
              Done
            </Button>
          )}
        </span>
      </div>
    )
  }
  return (
    <main class="main" aria-label="Todo">
      <PageTools>
        <span class="sub">{open.length} open</span>
        <span class="grow" />
        <Seg label="Group by" value={by} options={[GroupBy.Category, GroupBy.Repo] as const} names={{ category: 'By category', repo: 'By repo' }} onChange={setBy} />
        <PopPageButton page="todo" />
      </PageTools>
      <form
        onSubmit={e => {
          e.preventDefault()
          file()
        }}
        class="todo-add"
      >
        <PromptBox
          label="Describe a todo"
          placeholder="Describe the item and let Claude file it"
          value={text}
          onChange={setText}
          submitOn={SubmitOn.Enter}
          onSubmit={file}
          pictures={pictures}
          acts={
            <>
              <Button icon={ICON.plus} onClick={() => setForm('add')}>
                Add by hand
              </Button>
              <Button kind="main" isSubmit disabled={filing || pictures.isAdding || !text.trim()}>
                {filing ? 'Filing…' : 'File it'}
              </Button>
            </>
          }
        />
      </form>
      <div class="stack todo-list">
        {order.map(g => (
          <section key={g} aria-label={g} class="todo-group">
            <h2 class="side-label" data-tone={g === 'filing' ? Tone.Info : undefined}>
              {by === GroupBy.Repo && g !== 'filing' ? g : g[0]?.toUpperCase() + g.slice(1)} <Pill>{groups.get(g)?.length}</Pill>
            </h2>
            {groups.get(g)?.map(item)}
          </section>
        ))}
        {!open.length && <Empty>Nothing on the list.</Empty>}
        {doneToday.length > 0 && (
          <div class="todo-group">
            <button type="button" class="link side-group-head" aria-expanded={showDone} onClick={() => setShowDone(x => !x)}>
              <Chevron isShut={!showDone} /> <span class="side-label">Done today</span> <Pill>{doneToday.length}</Pill>
            </button>
            {showDone &&
              doneToday.map(t => (
                <RowBox key={t.id} isLine class="sub" data-todo={t.id}>
                  <span class="in-tone" data-tone={STATE.done.tone}>
                    <Glyph mark={STATE.done.glyph} />
                  </span>
                  <s class="grow ellipsis">{t.title}</s>
                  <Button size="small" onClick={() => void actOn('PATCH /v1/todos/{todoId}', { todoId: t.id }, { isDone: false })}>
                    Undo
                  </Button>
                </RowBox>
              ))}
          </div>
        )}
      </div>
      {form && (
        <TodoForm
          categories={data.categories}
          types={data.types}
          close={() => setForm(null)}
          {...(form === 'add'
            ? {
                add: {
                  title: text.trim(),
                  root: hereRoot,
                  folder,
                  pictures,
                  added: () => {
                    setText('')
                    pictures.clear()
                  },
                },
              }
            : { todo: form })}
        />
      )}
      {chosen.length > 0 && (
        <section aria-label="Hand off" class="todo-bar">
          <b>{chosen.length === 1 ? '1 todo' : `${chosen.length} todos`}</b>
          <Pick label="Where" value={where ?? handoffWhere} options={[TodoPlace.Worktree, TodoPlace.Branch] as const} names={{ worktree: 'Own worktree', branch: 'Current branch' }} onChange={setWhere} />
          <span class="sub todo-hint">one agent each, in their repos</span>
          <span class="grow" />
          <Button onClick={() => setSel(new Set())}>
            Clear
          </Button>
          <Button kind="main" disabled={busy} onClick={() => void handOff()}>
            {busy ? 'Handing off…' : 'Hand off'}
          </Button>
        </section>
      )}
    </main>
  )
}
