// Todo: the list across every repo, filed by Claude or added by hand, and
// handed to agents a few at a time.

import { useState } from 'preact/hooks'
import { type Agent, act, ago, call, enc, home, onlyOne, openAgent, useApi, useLive, useNav, useOnce } from '../api.ts'
import { Empty, Seg, Thumbs, usePasted } from '../ui.tsx'
import { type Editable, TodoForm } from './todoform.tsx'

type Todo = { id: string; title: string; category: string; type: string | null; note: string; by: 'you' | 'claude'; createdAt: number; doneAt: number | null; root: string; repo: string; branch?: string | null; filing: 'filing' | 'failed' | null; filingError?: string | null; handoff: { name: string; where: 'tab' | 'bg'; at: number; pane: string | null; server: string | null; agentId?: string | null } | null; images?: { n: number; path: string }[] }
type List = { todos: Todo[]; categories: string[]; types: string[] }
const CAT_COLOR: Record<string, string> = { bug: 'var(--red)', feature: 'var(--patina)', 'follow-up': 'var(--yellow)', docs: 'var(--blue)', question: 'var(--mauve)', other: 'var(--subtext0)' }
// The agent a todo was handed to: dominusd finds it as Todo's g does
// (services/todos/agent.ts), with the tab server's start time this window
// doesn't have, so a pane id a restarted server reused isn't taken for it.
const handedTo = (t: { handoff: Todo['handoff'] }, agents: readonly Agent[]): Agent | undefined => {
  const id = t.handoff?.agentId
  return id ? agents.find(a => a.id === id) : undefined
}
// Done today is since midnight.
const startOfDay = (now = Date.now()) => new Date(now).setHours(0, 0, 0, 0)

export function TodoScreen() {
  const { snapshot } = useLive()
  const { route, lastAgent } = useNav()
  const { data, reload } = useApi<List>('/v1/todos')
  const [busy, once] = useOnce()
  const [scope, setScope] = useState<'all' | 'repo'>('all')
  const [by, setBy] = useState<'category' | 'repo'>('category')
  const [text, setText] = useState('')
  const { images, paste, remove, clear } = usePasted('todo')
  const [sel, setSel] = useState<Set<string>>(new Set())
  // Not chosen: dominusd starts it as Settings › Todo › Hand-off says.
  const [where, setWhere] = useState<'worktree' | 'branch' | null>(null)
  const [, addOnce] = useOnce()
  // What a hand-off does unless you choose: Settings › Todo › Hand-off.
  const settings = useApi<{ sections: { rows: { key?: string; value?: unknown }[] }[] }>('/v1/settings')
  const handoffWhere = settings.data?.sections.flatMap(x => x.rows).find(r => r.key === 'todo.handoff.branch')?.value === 'branch' ? 'branch' : 'worktree'
  const [showDone, setShowDone] = useState(false)
  // The form open now: adding by hand, or editing this todo.
  const [form, setForm] = useState<'add' | Editable | null>(null)
  if (!data) return <Empty>Reading the list…</Empty>
  // "This repo" is the agent you opened last's, else your newest agent's;
  // with none, dominusd files in Settings' Default folder.
  const here = snapshot?.agents.find(a => a.id === (route.agentId ?? lastAgent))?.cwd ?? snapshot?.agents.find(a => !a.isWatcher)?.cwd ?? ''
  // The todo root that holds it: the root itself or a folder under it, never
  // a sibling that only shares the start (~/x/api2 isn't in ~/x/api), and
  // never a todo with no root at all. The deepest such root, and a folder
  // that's no repo (a todo added from ~/projects) only as itself: an agent
  // in ~/projects/api isn't in ~/projects' list.
  const holds = (t: Todo) => t.root && (here === t.root || (t.repo !== 'none' && here.startsWith(`${t.root}/`)))
  const hereRoot = data.todos.filter(holds).map(t => t.root).sort((x, y) => y.length - x.length)[0] ?? here
  const inScope = data.todos.filter(t => scope === 'all' || t.root === hereRoot)
  const open = inScope.filter(t => !t.doneAt)
  const doneToday = inScope.filter(t => t.doneAt && t.doneAt >= startOfDay())
  const groups = new Map<string, Todo[]>()
  for (const t of open) {
    const g = t.filing ? 'filing' : by === 'category' ? t.category : t.repo
    groups.set(g, [...(groups.get(g) ?? []), t])
  }
  const order = [...groups.keys()].sort((a, b) => (a === 'filing' ? -1 : b === 'filing' ? 1 : by === 'category' ? data.categories.indexOf(a) - data.categories.indexOf(b) : a.localeCompare(b)))
  // The agent's own folder: dominusd finds its repo. With none (no agent
  // open), it files in Settings' Default folder.
  const folder = here
  // One at a time: a double click would start two filers.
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
    // One call per repo: each todo's agent starts in the repo it belongs to.
    const roots = new Map<string, string[]>()
    for (const t of chosen) roots.set(t.root, [...(roots.get(t.root) ?? []), t.id])
    // What wasn't handed off stays chosen, so Hand off can be pressed again
    // for it, and only that: one call answers for its whole repo, so which
    // todos went is read from the list (a hand-off since this one began).
    await once(async () => {
      const began = Date.now()
      for (const [root, ids] of roots) await act('POST', '/v1/todos/handoff', { todoIds: ids, folder: root, ...(where ? { inWorktree: where === 'worktree' } : {}) })
      const now = await call<List>('GET', '/v1/todos')
      const went = (id: string) => (now.body?.todos?.find(t => t.id === id)?.handoff?.at ?? 0) >= began
      setSel(s => new Set([...s].filter(id => !went(id))))
    })
  }
  const toggle = (id: string, on: boolean) => setSel(s => (on ? new Set([...s, id]) : new Set([...s].filter(x => x !== id))))
  const item = (t: Todo) => {
    const on = sel.has(t.id)
    const agent = handedTo(t, snapshot?.agents ?? [])
    const meta = t.filing === 'filing' ? `Claude is filing this, since ${new Date(t.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : t.filing === 'failed' ? `filing failed: ${t.filingError ?? 'no reason given'}` : t.handoff ? `→ handed to ${t.handoff.name} ${t.handoff.where === 'bg' ? 'in the background' : 'in a tab'} ${ago(t.handoff.at)} ago` : `added by ${t.by === 'you' ? 'you' : 'Claude'} ${ago(t.createdAt)} ago${t.branch ? ` on ${t.branch}` : ''}`
    return (
      <div key={t.id} class="item" data-todo={t.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, padding: '10px 12px', borderRadius: 10, background: on ? 'rgba(95, 204, 169, 0.07)' : 'var(--mantle)', border: `1px solid ${on ? 'var(--patina)' : t.id === route.id ? 'var(--surface1)' : '#1d2120'}` }}>
        <input type="checkbox" aria-label={`Select ${t.title}`} disabled={!!t.filing} checked={on} onChange={e => toggle(t.id, (e.target as HTMLInputElement).checked)} style={{ marginTop: 3, accentColor: 'var(--patina)' }} />
        <div class="grow" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600 }}>{t.title}</span>
            {t.type && <span class="chip">{t.type}</span>}
            <span class="chip">{t.repo}</span>
            {t.images?.length ? <span class="chip">{t.images.length} image{t.images.length > 1 ? 's' : ''}</span> : null}
          </span>
          {t.note && <span class="sub">{t.note}</span>}
          <span style={{ fontSize: 11.5, color: t.filing === 'failed' ? 'var(--red)' : t.filing || t.handoff ? 'var(--blue)' : 'var(--subtext0)' }}>{meta}</span>
        </div>
        <span style={{ display: 'flex', gap: 6 }}>
          {/* Drop takes back a filing only: a row drawn before the filer finished
              would otherwise delete the todo it filed under the same id. */}
          {t.filing === 'filing' && (
            <button type="button" class="b b-line" onClick={() => void onlyOne(`drop:${t.id}`, () => act('DELETE', `/v1/todos/${enc(t.id)}?ifFiling=true`))}>
              Drop
            </button>
          )}
          {t.filing === 'failed' && (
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
          {/* Not while Claude files it: the filer writes the same todo. */}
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
        <span class="sub">
          {open.length} open · {scope === 'all' ? 'all repos' : home(hereRoot)}
        </span>
        <span class="grow" />
        <Seg label="Scope" value={scope} options={['all', 'repo'] as const} names={{ all: 'All repos', repo: 'This repo' }} onChange={setScope} />
        <Seg label="Group by" value={by} options={['category', 'repo'] as const} names={{ category: 'By category', repo: 'By repo' }} onChange={setBy} />
      </header>
      <form
        onSubmit={e => {
          e.preventDefault()
          if (text.trim()) void fileIt()
        }}
        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', borderRadius: 10, background: 'var(--crust)', border: '1px solid var(--surface1)' }}
      >
        <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color: 'var(--patina)' }}>CLAUDE</span>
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
          <span class="sub" style={{ fontSize: 11.5 }}>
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
            <h2 style={{ fontSize: 11, fontWeight: 600, letterSpacing: '.06em', color: g === 'filing' ? 'var(--blue)' : by === 'category' ? (CAT_COLOR[g] ?? 'var(--subtext0)') : 'var(--subtext0)' }}>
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
                <div key={t.id} data-todo={t.id} class="row sub" style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 8px', borderRadius: 6 }}>
                  <span style={{ color: 'var(--green)' }}>✓</span>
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
      {/* The pictures pasted go with a todo added by hand, as with File it,
          rather than riding along on the next one. */}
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
        <section aria-label="Hand off" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderRadius: 10, background: 'var(--mantle)', border: '1px solid var(--patina)' }}>
          <b>
            {chosen.length} todo{chosen.length > 1 ? 's' : ''} →
          </b>
          <Seg label="Where" value={where ?? handoffWhere} options={['worktree', 'branch'] as const} names={{ worktree: 'worktree', branch: 'this branch' }} onChange={setWhere} />
          <span class="sub" style={{ fontSize: 12 }}>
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
