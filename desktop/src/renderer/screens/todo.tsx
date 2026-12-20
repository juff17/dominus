import { useState } from 'preact/hooks'
import { type Agent, act, ago, call, enc, onlyOne, openAgent, useApi, useLive, useNav, useOnce } from '../api.ts'
import { Empty, ImageFor, Pick, Seg, Thumbs, usePasted } from '../ui.tsx'
import { type Editable, TodoForm } from './todoform.tsx'
import { PopPageButton } from './popout.tsx'

const HandoffWhere = { Tab: 'tab', Bg: 'bg' } as const
type HandoffWhere = (typeof HandoffWhere)[keyof typeof HandoffWhere]
const Filing = { Filing: 'filing', Failed: 'failed' } as const
type Filing = (typeof Filing)[keyof typeof Filing]
const ItemBy = { You: 'you', Claude: 'claude' } as const
type ItemBy = (typeof ItemBy)[keyof typeof ItemBy]
type Todo = { id: string; title: string; category: string; type: string | null; note: string; by: ItemBy; createdAt: number; doneAt: number | null; root: string; repo: string; branch?: string | null; filing: Filing | null; filingError?: string | null; handoff: { name: string; where: HandoffWhere; at: number; pane: string | null; server: string | null; agentId?: string | null } | null; images?: { n: number; path: string }[] }
type List = { todos: Todo[]; categories: string[]; types: string[] }
const CAT_COLOR: Record<string, string> = { bug: 'var(--red)', feature: 'var(--accent)', 'follow-up': 'var(--yellow)', docs: 'var(--blue)', question: 'var(--mauve)', other: 'var(--sub)' }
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
  const { data, reload } = useApi<List>('/v1/todos')
  const [busy, once] = useOnce()
  const [by, setBy] = useState<GroupBy>('category')
  const [text, setText] = useState('')
  const { images, paste, remove, clear } = usePasted(ImageFor.Todo)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [where, setWhere] = useState<TodoPlace | null>(null)
  const [, addOnce] = useOnce()
  const settings = useApi<{ sections: { rows: { key?: string; value?: unknown }[] }[] }>('/v1/settings')
  const handoffWhere = settings.data?.sections.flatMap(x => x.rows).find(r => r.key === 'todo.handoff.branch')?.value === 'branch' ? 'branch' : 'worktree'
  const [showDone, setShowDone] = useState(false)
  const [form, setForm] = useState<'add' | Editable | null>(null)
  if (!data) return <Empty>Reading the list…</Empty>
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
  const toggle = (id: string, on: boolean) => setSel(s => (on ? new Set([...s, id]) : new Set([...s].filter(x => x !== id))))
  const item = (t: Todo) => {
    const on = sel.has(t.id)
    const agent = handedTo(t, snapshot?.agents ?? [])
    const meta = t.filing === Filing.Filing ? `Claude is filing this, since ${new Date(t.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : t.filing === Filing.Failed ? `filing failed: ${t.filingError ?? 'no reason given'}` : t.handoff ? `→ handed to ${t.handoff.name} ${t.handoff.where === HandoffWhere.Bg ? 'in the background' : 'in a tab'} ${ago(t.handoff.at)} ago` : `added by ${t.by === ItemBy.You ? 'you' : 'Claude'} ${ago(t.createdAt)} ago${t.branch ? ` on ${t.branch}` : ''}`
    return (
      <div key={t.id} class="item" data-todo={t.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', borderRadius: 'var(--radius-lg)', background: on ? 'var(--accent-wash)' : 'var(--panel)', border: `1px solid ${on ? 'var(--accent)' : t.id === route.id ? 'var(--border)' : 'var(--hairline)'}` }}>
        <input type="checkbox" aria-label={`Select ${t.title}`} disabled={!!t.filing} checked={on} onChange={e => toggle(t.id, (e.target as HTMLInputElement).checked)} style={{ marginTop: 3, accentColor: 'var(--accent)' }} />
        <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600 }}>{t.title}</span>
            {t.type && <span class="chip">{t.type}</span>}
            <span class="chip">{t.repo}</span>
            {t.images?.length ? <span class="chip">{t.images.length} image{t.images.length > 1 ? 's' : ''}</span> : null}
          </span>
          {t.note && <span class="sub">{t.note}</span>}
          <span style={{ fontSize: 'var(--text-sm)', color: t.filing === Filing.Failed ? 'var(--danger)' : t.filing || t.handoff ? 'var(--info)' : 'var(--sub)' }}>{meta}</span>
        </div>
        <span style={{ display: 'flex', gap: 6 }}>
          {t.filing === Filing.Filing && (
            <button type="button" class="b b-line" onClick={() => void onlyOne(`drop:${t.id}`, () => act('DELETE', `/v1/todos/${enc(t.id)}?ifFiling=true`))}>
              Drop
            </button>
          )}
          {t.filing === Filing.Failed && (
            <>
              <button type="button" class="b b-line" onClick={() => void onlyOne(`retry:${t.id}`, () => act('POST', `/v1/todos/${enc(t.id)}/retry`))}>
                Retry
              </button>
              <button type="button" class="b b-line" onClick={() => void onlyOne(`drop:${t.id}`, () => act('DELETE', `/v1/todos/${enc(t.id)}?ifFiling=true`))}>
                Drop
              </button>
            </>
          )}
          {!t.filing && agent && (
            <button type="button" class="b b-line" onClick={() => openAgent(agent)}>
              Go to agent
            </button>
          )}
          {!t.filing && !t.handoff && (
            <button type="button" class="b b-line" onClick={() => toggle(t.id, true)}>
              Hand off
            </button>
          )}
          {!t.filing && (
            <button type="button" class="b b-line" onClick={() => setForm(t)}>
              Edit
            </button>
          )}
          {!t.filing && (
            <button type="button" class="b b-line" onClick={() => void act('PATCH', `/v1/todos/${enc(t.id)}`, { isDone: true })}>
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
        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 'var(--radius-lg)', background: 'var(--sunken)', border: '1px solid var(--border)' }}
      >
        <span style={{ fontSize: 'var(--text-xs)', fontWeight: 600, letterSpacing: '.06em', color: 'var(--accent)' }}>CLAUDE</span>
        <input
          aria-label="Describe a todo"
          class="grow"
          placeholder="Describe the item and let Claude file it"
          value={text}
          onInput={e => setText((e.target as HTMLInputElement).value)}
          onPaste={e => void paste(e)}
          style={{ border: 0, background: 'transparent', outline: 'none' }}
        />
        {!images.length && (
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            images paste in
          </span>
        )}
        <button type="button" class="b b-line" onClick={() => setForm('add')}>
          Add by hand
        </button>
        <button type="submit" class="b b-fill" disabled={!text.trim()}>
          File it
        </button>
      </form>
      <Thumbs images={images} remove={remove} />
      <div class="stack" style={{ flex: 1, minHeight: 0, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {order.map(g => (
          <section key={g} aria-label={g} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h2 style={{ fontSize: 'var(--text-xs)', fontWeight: 600, letterSpacing: '.06em', color: g === 'filing' ? 'var(--info)' : by === GroupBy.Category ? (CAT_COLOR[g] ?? 'var(--sub)') : 'var(--sub)' }}>
              {g.toUpperCase()} <span class="pill">{groups.get(g)?.length}</span>
            </h2>
            {groups.get(g)?.map(item)}
          </section>
        ))}
        {!open.length && <Empty>Nothing on the list.</Empty>}
        {doneToday.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <button type="button" class="link sub" onClick={() => setShowDone(x => !x)}>
              {showDone ? '▾' : '▸'} done today {doneToday.length}
            </button>
            {showDone &&
              doneToday.map(t => (
                <div key={t.id} data-todo={t.id} class="row sub" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 8px', borderRadius: 'var(--radius-sm)' }}>
                  <span style={{ color: 'var(--ok)' }}>✓</span>
                  <span class="grow" style={{ textDecoration: 'line-through' }}>
                    {t.title}
                  </span>
                  <button type="button" class="b b-line" style={{ height: 22 }} onClick={() => void act('PATCH', `/v1/todos/${enc(t.id)}`, { isDone: false })}>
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
        <section aria-label="Hand off" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 'var(--radius-lg)', background: 'var(--panel)', border: '1px solid var(--accent)' }}>
          <b>
            {chosen.length} todo{chosen.length > 1 ? 's' : ''} →
          </b>
          <Pick label="Where" value={where ?? handoffWhere} options={[TodoPlace.Worktree, TodoPlace.Branch] as const} names={{ worktree: 'worktree', branch: 'this branch' }} onChange={setWhere} />
          <span class="sub" style={{ fontSize: 'var(--text-sm)' }}>
            one agent each, in their repos
          </span>
          <span class="grow" />
          <button type="button" class="b b-line" onClick={() => setSel(new Set())}>
            Clear
          </button>
          <button type="button" class="b b-fill" disabled={busy} onClick={() => void handOff()}>
            Hand off
          </button>
        </section>
      )}
    </main>
  )
}
