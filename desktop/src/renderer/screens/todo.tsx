import { memo } from 'preact/compat'
import { useState } from 'preact/hooks'
import { type Agent, type AgoOf, ask, openAgent, useLive, useNav, useOnce } from '../api.ts'
import { onlyOne, useOnlyOne } from '../onlyone.ts'
import { agentAt } from '../agentids.ts'
import { timeOf } from '../clock.ts'
import { useSteady, useWhileShown } from '../effects.ts'
import { keptForms } from '../keptform.ts'
import { type Got, actOn, send, useGotCurrent, useSettings } from '../endpoints.ts'
import { PromptBox, SubmitOn } from '../dictation/promptbox.tsx'
import { Ages, Check, Pill, RowBox, Tag } from '../parts.tsx'
import { ReadError } from '../readerror.tsx'
import { useSameList } from '../samelist.ts'
import { STATE, Tone } from '../states.ts'
import { Chevron, Glyph, ICON } from '../icons.tsx'
import { Empty, ImageFor, Pick, Seg, forget, numbered, useKeptForm } from '../ui.tsx'
import { PopPageButton } from './popout.tsx'
import { type Editable, TodoForm, typeName } from './todoform.tsx'
import { Button } from '../button.tsx'
import { PageTools } from '../pagetools.tsx'

type Todo = Got<'GET /v1/todos'>['todos'][number]
const NONE: readonly Todo[] = []
const handedTo = (t: { handoff: Todo['handoff'] }, agents: readonly Agent[]): Agent | undefined => {
  const id = t.handoff?.agentId
  return id ? agents.find(a => a.id === id) : undefined
}
const startOfDay = (now = Date.now()) => new Date(now).setHours(0, 0, 0, 0)

async function drop(t: Todo): Promise<void> {
  if (await ask(`Discard “${t.title}”? It isn’t filed yet, so this deletes it.`, 'Discard', true)) await onlyOne(`drop:${t.id}`, () => actOn('DELETE /v1/todos/{todoId}', { todoId: t.id, ifFiling: true }))
}

function metaOf(t: Todo, ago: AgoOf): string {
  if (t.filing === 'filing') return `Claude is filing this, since ${timeOf(t.createdAt)}`
  if (t.filing === 'failed') return `filing failed: ${t.filingError ?? 'no reason given'}`
  if (t.handoff) return `handed to ${t.handoff.name} ${t.handoff.where === 'bg' ? 'in the background' : 'in a tab'} ${ago(t.handoff.at)} ago`
  return `added by ${t.by === 'you' ? 'you' : 'Claude'} ${ago(t.createdAt)} ago${t.branch ? ` on ${t.branch}` : ''}`
}

type ItemProps = { t: Todo; agent: Agent | undefined; isOn: boolean; isHere: boolean; isOpening: boolean; toggle: (id: string, on: boolean) => void; edit: (id: string) => Promise<void> }
const TodoItem = memo(({ t, agent, isOn, isHere, isOpening, toggle, edit }: ItemProps) => (
  <div class={`card item todo-item${isOn ? ' sel' : ''}`} data-todo={t.id} aria-current={isHere ? 'true' : undefined}>
    <Check label={`Select ${t.title}`} disabled={!!t.filing} on={isOn} onChange={x => toggle(t.id, x)} />
    <div class="todo-text">
      <span class="todo-top">
        <b>{t.title}</b>
        {t.type && <Tag>{typeName(t.type)}</Tag>}
        <Tag>{t.repo}</Tag>
        {t.images?.length ? <Tag>{t.images.length === 1 ? '1 image' : `${t.images.length} images`}</Tag> : null}
      </span>
      {t.note && <span class="sub">{t.note}</span>}
      <span class="todo-meta in-tone" data-tone={t.filing === 'failed' ? Tone.Danger : t.filing || t.handoff ? Tone.Info : Tone.Quiet}>
        <Ages say={ago => metaOf(t, ago)} />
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
        <Button size="small" disabled={isOpening} onClick={() => void edit(t.id)}>
          {isOpening ? 'Opening…' : 'Edit'}
        </Button>
      )}
      {!t.filing && (
        <Button size="small" onClick={() => void actOn('PATCH /v1/todos/{todoId}', { todoId: t.id }, { isDone: true })}>
          Done
        </Button>
      )}
    </span>
  </div>
))

const quick = keptForms<{ folder: string }>(forget, 'filing the todo you described').at('')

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
  const { text, pictures } = useKeptForm(quick, ImageFor.Todo)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [where, setWhere] = useState<TodoPlace | null>(null)
  const [filing, addOnce] = useOnlyOne(quick.id)
  const settings = useSettings().data
  const handoffWhere = settings?.sections.flatMap(x => x.rows).find(r => r.key === 'todo.handoff.branch')?.value === 'branch' ? 'branch' : 'worktree'
  const [showDone, setShowDone] = useState(false)
  const [form, setForm] = useState<'add' | Editable | null>(null)
  const [opening, setOpening] = useState('')
  const answered = useWhileShown((t: Editable | undefined) => {
    setOpening('')
    if (t) setForm(t)
  })
  const edit = useSteady(async (id: string) => {
    setOpening(id)
    answered((await confirmed())?.todos.find(t => t.id === id))
  })
  const toggle = useSteady((id: string, on: boolean) => setSel(s => (on ? new Set([...s, id]) : new Set([...s].filter(x => x !== id)))))
  const todos = useSameList(data?.todos ?? NONE, t => t.id)
  if (!data) return error ? <ReadError what="the list" why={error} /> : <Empty>Reading the list…</Empty>
  const here = quick.picks().folder ?? agentAt(snapshot?.agents ?? [], route.agentId ?? lastAgent ?? undefined)?.cwd ?? snapshot?.agents.find(a => !a.isWatcher)?.cwd ?? ''
  const holds = (t: Todo) => t.root && (here === t.root || (t.repo !== 'none' && here.startsWith(`${t.root}/`)))
  const hereRoot = todos.filter(holds).map(t => t.root).sort((x, y) => y.length - x.length)[0] ?? here
  const open = todos.filter(t => !t.doneAt)
  const doneToday = todos.filter(t => t.doneAt && t.doneAt >= startOfDay())
  const groups = new Map<string, Todo[]>()
  for (const t of open) {
    const g = t.filing ? 'filing' : by === GroupBy.Category ? t.category : t.repo
    groups.set(g, [...(groups.get(g) ?? []), t])
  }
  const names: readonly string[] = data.categories
  const order = [...groups.keys()].sort((a, b) => (a === 'filing' ? -1 : b === 'filing' ? 1 : by === GroupBy.Category ? names.indexOf(a) - names.indexOf(b) : a.localeCompare(b)))
  const folder = here
  const type = (words: string) => {
    quick.type(words)
    quick.pick({ folder: words.trim() && folder ? folder : undefined })
  }
  const fileIt = () =>
    addOnce(async () => {
      const { images } = pictures
      const res = await actOn('POST /v1/todos/file', {}, { text, folder, images: numbered(images) })
      if (!res.isOk) return
      quick.sent(text, images)
      quick.leave()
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
          onChange={type}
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
            {groups.get(g)?.map(t => (
              <TodoItem key={t.id} t={t} agent={handedTo(t, snapshot?.agents ?? [])} isOn={sel.has(t.id)} isHere={t.id === route.id} isOpening={opening === t.id} toggle={toggle} edit={edit} />
            ))}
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
                    quick.sent(text, pictures.images)
                    quick.leave()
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
