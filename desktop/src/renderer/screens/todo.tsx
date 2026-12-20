import { useState } from 'preact/hooks'
import { type Agent, act, ago, ask, call, enc, onlyOne, openAgent, useApi, useLive, useNav, useOnce } from '../api.ts'
import { timeOf } from '../clock.ts'
import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { Check, Pill, Tag } from '../parts.tsx'
import { STATE, Tone } from '../states.ts'
import { Chevron, Empty, ICON, Icon, ImageFor, Pick, Seg, Thumbs, usePasted } from '../ui.tsx'
import { PopPageButton } from './popout.tsx'
import { type Editable, TodoForm, typeName } from './todoform.tsx'

const HandoffWhere = { Tab: 'tab', Bg: 'bg' } as const
type HandoffWhere = (typeof HandoffWhere)[keyof typeof HandoffWhere]
const Filing = { Filing: 'filing', Failed: 'failed' } as const
type Filing = (typeof Filing)[keyof typeof Filing]
const ItemBy = { You: 'you', Claude: 'claude' } as const
type ItemBy = (typeof ItemBy)[keyof typeof ItemBy]
type Todo = { id: string; title: string; category: string; type: string | null; note: string; by: ItemBy; createdAt: number; doneAt: number | null; root: string; repo: string; branch?: string | null; filing: Filing | null; filingError?: string | null; handoff: { name: string; where: HandoffWhere; at: number; pane: string | null; server: string | null; agentId?: string | null } | null; images?: { n: number; path: string }[] }
type List = { todos: Todo[]; categories: string[]; types: string[] }
const CAT_TONE: Record<string, Tone> = { filing: Tone.Info, bug: Tone.Danger, feature: Tone.Ok, 'follow-up': Tone.Note, docs: Tone.Info, question: Tone.Merged }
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
  const { data, error, reload } = useApi<List>('/v1/todos')
  const [busy, once] = useOnce()
  const [by, setBy] = useState<GroupBy>('category')
  const [text, setText] = useState('')
  const { images, paste, remove, clear } = usePasted(ImageFor.Todo)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [where, setWhere] = useState<TodoPlace | null>(null)
  const [filing, addOnce] = useOnce()
  const settings = useApi<{ sections: { rows: { key?: string; value?: unknown }[] }[] }>('/v1/settings')
  const handoffWhere = settings.data?.sections.flatMap(x => x.rows).find(r => r.key === 'todo.handoff.branch')?.value === 'branch' ? 'branch' : 'worktree'
  const [showDone, setShowDone] = useState(false)
  const [form, setForm] = useState<'add' | Editable | null>(null)
  if (!data) return <Empty>{error ? `Couldn’t read the list: ${error}` : 'Reading the list…'}</Empty>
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
  const order = [...groups.keys()].sort((a, b) => (a === 'filing' ? -1 : b === 'filing' ? 1 : by === GroupBy.Category ? data.categories.indexOf(a) - data.categories.indexOf(b) : a.localeCompare(b)))
  const folder = here
  const fileIt = () =>
    addOnce(async () => {
      const res = await act('POST', '/v1/todos/file', { text, folder, images: images.map(({ path }, i) => ({ n: i + 1, path })) })
      if (res.isOk) {
        setText('')
        clear()
      }
    })
  const chosen = open.filter(t => sel.has(t.id))
  const handOff = async () => {
    const roots = new Map<string, string[]>()
    for (const t of chosen) roots.set(t.root, [...(roots.get(t.root) ?? []), t.id])
    await once(async () => {
      const began = Date.now()
      for (const [root, ids] of roots) await act('POST', '/v1/todos/handoff', { todoIds: ids, folder: root, ...(where ? { inWorktree: where === TodoPlace.Worktree } : {}) })
      const now = await call<List>('GET', '/v1/todos')
      const went = (id: string) => (now.body?.todos?.find(t => t.id === id)?.handoff?.at ?? 0) >= began
      setSel(s => new Set([...s].filter(id => !went(id))))
    })
  }
  const drop = async (t: Todo) => {
    if (await ask(`Discard “${t.title}”? It isn’t filed yet, so this deletes it.`, 'Discard', true)) await onlyOne(`drop:${t.id}`, () => act('DELETE', `/v1/todos/${enc(t.id)}?ifFiling=true`))
  }
  const toggle = (id: string, on: boolean) => setSel(s => (on ? new Set([...s, id]) : new Set([...s].filter(x => x !== id))))
  const item = (t: Todo) => {
    const on = sel.has(t.id)
    const agent = handedTo(t, snapshot?.agents ?? [])
    const meta = t.filing === Filing.Filing ? `Claude is filing this, since ${timeOf(t.createdAt)}` : t.filing === Filing.Failed ? `filing failed: ${t.filingError ?? 'no reason given'}` : t.handoff ? `handed to ${t.handoff.name} ${t.handoff.where === HandoffWhere.Bg ? 'in the background' : 'in a tab'} ${ago(t.handoff.at)} ago` : `added by ${t.by === ItemBy.You ? 'you' : 'Claude'} ${ago(t.createdAt)} ago${t.branch ? ` on ${t.branch}` : ''}`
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
          <span class="todo-meta in-tone" data-tone={t.filing === Filing.Failed ? Tone.Danger : t.filing || t.handoff ? Tone.Info : Tone.Quiet}>
            {meta}
          </span>
        </div>
        <span class="todo-acts">
          {t.filing === Filing.Failed && (
            <button type="button" class="b b-line b-small" onClick={() => void onlyOne(`retry:${t.id}`, () => act('POST', `/v1/todos/${enc(t.id)}/retry`))}>
              Try again
            </button>
          )}
          {t.filing && (
            <button type="button" class="b b-line b-small" onClick={() => void drop(t)}>
              Discard
            </button>
          )}
          {!t.filing && agent && (
            <button type="button" class="b b-line b-small" onClick={() => openAgent(agent)}>
              Go to session
            </button>
          )}
          {!t.filing && (
            <button type="button" class="b b-line b-small" onClick={() => setForm(t)}>
              Edit
            </button>
          )}
          {!t.filing && (
            <button type="button" class="b b-line b-small" onClick={() => void act('PATCH', `/v1/todos/${enc(t.id)}`, { isDone: true })}>
              Done
            </button>
          )}
        </span>
      </div>
    )
  }
  return (
    <main class="main" aria-label="Todo">
      <header class="head">
        <h1>Todo</h1>
        <span class="sub">{open.length} open</span>
        <span class="grow" />
        <Seg label="Group by" value={by} options={[GroupBy.Category, GroupBy.Repo] as const} names={{ category: 'By category', repo: 'By repo' }} onChange={setBy} />
        <PopPageButton page="todo" />
      </header>
      <form
        onSubmit={e => {
          e.preventDefault()
          if (text.trim()) void fileIt()
        }}
        class="todo-add"
      >
        <PromptBox
          label="Describe a todo"
          placeholder="Describe the item and let Claude file it"
          value={text}
          onChange={setText}
          submitOn={SubmitOn.Enter}
          onSubmit={() => {
            if (text.trim()) void fileIt()
          }}
          onPaste={e => void paste(e)}
        >
          <span class="side-label" data-tone={Tone.Accent}>
            Claude
          </span>
          {!images.length && <span class="sub todo-hint">Paste images to attach them</span>}
          <button type="button" class="b b-line" onClick={() => setForm('add')}>
            <Icon d={ICON.plus} size={14} width={2} /> Add by hand
          </button>
          <button type="submit" class="b b-fill" disabled={filing || !text.trim()}>
            {filing ? 'Filing…' : 'File it'}
          </button>
        </PromptBox>
      </form>
      <Thumbs images={images} remove={remove} />
      <div class="stack todo-list">
        {order.map(g => (
          <section key={g} aria-label={g} class="todo-group">
            <h2 class="side-label" data-tone={g === 'filing' || by === GroupBy.Category ? CAT_TONE[g] : undefined}>
              {g} <Pill>{groups.get(g)?.length}</Pill>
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
                <div key={t.id} data-todo={t.id} class="side-row line sub">
                  <span class="in-tone" data-tone={STATE.done.tone}>
                    {STATE.done.glyph}
                  </span>
                  <s class="grow ellipsis">{t.title}</s>
                  <button type="button" class="b b-line b-small" onClick={() => void act('PATCH', `/v1/todos/${enc(t.id)}`, { isDone: false })}>
                    Undo
                  </button>
                </div>
              ))}
          </div>
        )}
      </div>
      {form && (
        <TodoForm
          categories={data.categories}
          types={data.types}
          close={() => setForm(null)}
          saved={reload}
          {...(form === 'add'
            ? {
                add: {
                  title: text.trim(),
                  root: hereRoot,
                  folder,
                  images,
                  paste,
                  remove,
                  added: () => {
                    setText('')
                    clear()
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
          <button type="button" class="b b-line" onClick={() => setSel(new Set())}>
            Clear
          </button>
          <button type="button" class="b b-fill" disabled={busy} onClick={() => void handOff()}>
            {busy ? 'Handing off…' : 'Hand off'}
          </button>
        </section>
      )}
    </main>
  )
}
