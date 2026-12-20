import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Dialog, MonitorState, Screen, act, ask, go, openAgent, openDialog, say, useApi, useLive } from '../api.ts'
import { STATE } from '../states.ts'
import { autoFocus, Hit, ICON, Icon, Scrim } from '../ui.tsx'
import { popAgent } from '../windows.ts'
import { nameOf, whereOf } from './board.tsx'
import { type Searched, assigneeOf, inPalette, statusOf } from './ticket-search.ts'

type Row = { id: string; glyph: string; color: string; text: string; sub: string; run: () => void; pop?: () => void; isStaying?: boolean }
type Prs = { prs: { forge: string; repo: string; number: number; title: string; url: string }[] }
type Todos = { todos: { id: string; title: string; repo: string; doneAt: number | null }[] }
type Tickets = { tickets: Searched[]; board: { columns: { id: string; name: string }[] } | null }
type SettingsView = { sections: { id: string; name: string; rows: { key?: string; label?: string; head?: string }[] }[] }

async function restartStopped(agents: readonly { id: string; isStopped: boolean; jobId: string | null; isWatcher: boolean }[]): Promise<void> {
  const ids = agents.filter(a => a.isStopped && a.jobId && !a.isWatcher).map(a => a.id)
  if (!ids.length) return say({ isOk: false, message: 'No background agent is stopped' })
  const text = ids.length === 1 ? 'Restart the stopped background agent?' : `Restart all ${ids.length} stopped background agents?`
  if (await ask(text, 'Restart')) await act('POST', '/v1/agents/restart-stopped', { agentIds: ids })
}

const CAP = 6
const TICKETS = 'TICKETS'
const keyOf = (name: string, r: Pick<Row, 'id'>) => `${name}\0${r.id}`

export function Palette() {
  const { snapshot } = useLive()
  const [q, setQ] = useState('')
  const [sel, setSel] = useState<string | null>(null)
  const [isAll, setIsAll] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => autoFocus(input.current), [])
  const prs = useApi<Prs>('/v1/prs')
  const todos = useApi<Todos>('/v1/todos?done=false')
  const tickets = useApi<Tickets>('/v1/tickets')
  const settings = useApi<SettingsView>('/v1/settings')
  const ql = q.trim().toLowerCase()
  const has = (...s: string[]) => !ql || s.some(x => x.toLowerCase().includes(ql))
  const close = () => openDialog(null)
  const columns = tickets.data?.board?.columns ?? []
  const found = inPalette(tickets.data?.tickets ?? [], columns, q)
  const seventh = found[CAP]
  const showAll: Row[] =
    seventh && !isAll
      ? [
          {
            id: 'show-all',
            glyph: '⌄',
            color: 'var(--sub)',
            text: `Show all ${found.length} tickets`,
            sub: '',
            isStaying: true,
            run: () => {
              setIsAll(true)
              setSel(keyOf(TICKETS, { id: seventh.key }))
              input.current?.focus()
            },
          },
        ]
      : []
  const groups: [string, Row[]][] = [
    [
      'AGENTS',
      (snapshot?.agents ?? [])
        .filter(a => !a.isWatcher && a.role !== 'logs' && has(nameOf(a), a.repo, a.prompt))
        .map(a => {
          const s = a.isStopped ? STATE.stopped : STATE[a.state]
          return { id: a.id, glyph: s.glyph, color: s.color, text: nameOf(a), sub: `${whereOf(a)} · ${a.cmd || a.prompt.split('\n')[0]}`, run: () => openAgent(a), pop: () => popAgent(a) }
        }),
    ],
    [
      'MONITORS AND PRS',
      [
        ...(snapshot?.agents ?? []).flatMap(a =>
          a.monitors.filter(m => m.state !== MonitorState.Ended && has(m.description, a.repo)).map(m => ({ id: m.key, glyph: '◉', color: 'var(--watch)', text: m.description, sub: m.event?.line ?? '', run: () => go({ screen: Screen.Monitors, id: m.key }) })),
        ),
        ...(prs.data?.prs ?? []).filter(p => has(p.title, p.repo, `#${p.number}`)).map(p => ({ id: p.url, glyph: '⎇', color: 'var(--merged)', text: `${p.repo} #${p.number} · ${p.title}`, sub: p.forge, run: () => go({ screen: Screen.Monitors, tab: 'prs' }) })),
      ],
    ],
    [
      TICKETS,
      [
        ...(isAll ? found : found.slice(0, CAP)).map(t => ({ id: t.key, glyph: '◇', color: 'var(--note)', text: `${t.key} · ${t.title}`, sub: [statusOf(t.column, columns), assigneeOf(t), t.type].filter(Boolean).join(' · '), run: () => go({ screen: Screen.Tickets, id: t.key }) })),
        ...showAll,
      ],
    ],
    ['TODOS', (todos.data?.todos ?? []).filter(t => !t.doneAt && has(t.title, t.repo)).map(t => ({ id: t.id, glyph: '☐', color: 'var(--caution)', text: t.title, sub: t.repo, run: () => go({ screen: Screen.Todo, id: t.id }) }))],
    [
      'ACTIONS',
      [
        { id: 'new-agent', glyph: '+', color: 'var(--accent)', text: q.trim() ? `New agent: ${q.trim()}` : 'New agent', sub: '', run: () => openDialog(Dialog.NewAgent, { prompt: q.trim() }) },
        { id: 'logs', glyph: '≡', color: 'var(--watch)', text: 'Logs', sub: 'Stream a service', run: () => go({ screen: Screen.Logs, tab: 'live' }) },
        { id: 'watchers', glyph: '◉', color: 'var(--watch)', text: 'Log watchers', sub: 'Logs › Watchers', run: () => go({ screen: Screen.Logs, tab: 'watchers' }) },
        { id: 'pipelines', glyph: '⏸', color: 'var(--warn)', text: 'Pipelines', sub: 'Monitors › Pipelines', run: () => go({ screen: Screen.Monitors, tab: 'pipelines' }) },
        { id: 'approvals', glyph: '↑', color: 'var(--warn)', text: 'Approvals', sub: `${snapshot?.counts.proposals ?? 0} waiting`, run: () => go({ screen: Screen.Approvals }) },
        { id: 'automations', glyph: '↯', color: 'var(--accent)', text: 'Automations', sub: 'What happens on its own', run: () => go({ screen: Screen.Automations }) },
        { id: 'restart', glyph: '↻', color: 'var(--info)', text: 'Restart stopped agents', sub: '', run: () => void restartStopped(snapshot?.agents ?? []) },
      ].filter(r => !ql || r.text.toLowerCase().includes(ql) || r.text.startsWith('New agent')),
    ],
    [
      'SETTINGS',
      (settings.data?.sections ?? []).flatMap(s => s.rows.filter(r => r.key && r.label && ql && has(r.label, s.name)).map(r => ({ id: `${s.id}:${r.key}`, glyph: '⚙', color: 'var(--dim)', text: `Settings › ${s.name} › ${r.label}`, sub: '', run: () => go({ screen: Screen.Settings, id: s.id }) }))),
    ],
  ]
  const shown = groups.map(([name, rows]) => [name, name === TICKETS ? rows : rows.slice(0, CAP)] as [string, Row[]]).filter(([, rows]) => rows.length)
  const keys = shown.flatMap(([name, rows]) => rows.map(r => keyOf(name, r)))
  const flat = shown.flatMap(([, rows]) => rows)
  const at = Math.max(0, sel === null ? 0 : keys.indexOf(sel))
  const run = (r: Row | undefined, isPop = false) => {
    if (!r) return
    if (r.isStaying) return r.run()
    close()
    if (isPop && r.pop) r.pop()
    else r.run()
  }
  const move = (to: number) => {
    setSel(keys[to] ?? null)
    list.current?.querySelectorAll('[role=option]')[to]?.scrollIntoView({ block: 'nearest' })
  }
  let i = -1
  return (
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label="Search or run" class="dialog" style={{ top: 110, transform: 'translateX(-50%)', width: 'min(960px, 92vw)', maxHeight: 'calc(100vh - 130px)' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', borderBottom: '1px solid var(--raised)' }}>
          <Icon d={ICON.search} color="var(--accent)" width={2} />
          <input
            aria-label="Search or run"
            ref={input}
            value={q}
            onInput={e => {
              setQ((e.target as HTMLInputElement).value)
              setSel(null)
              setIsAll(false)
              list.current?.scrollTo({ top: 0 })
            }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                move(Math.min(at + 1, flat.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                move(Math.max(at - 1, 0))
              } else if (e.key === 'Enter') run(flat[at], e.ctrlKey || e.metaKey)
            }}
            style={{ flex: 1, border: 0, background: 'transparent', font: 'var(--text-lg) var(--font-ui)', outline: 'none' }}
          />
        </label>
        <div ref={list} class="stack" role="listbox" aria-label="Results" style={{ display: 'flex', flexDirection: 'column', padding: 6, flex: '0 1 auto', minHeight: 0, maxHeight: 560, overflow: 'auto' }}>
          {shown.map(([name, rows]) => (
            <div key={name} style={{ display: 'flex', flexDirection: 'column' }}>
              <span class="sub" style={{ padding: '10px 10px 4px', fontSize: 'var(--text-xs)', fontWeight: 600, letterSpacing: '.06em' }}>
                {name}
              </span>
              {rows.map(r => {
                i++
                const on = i === at
                const idx = i
                return (
                  <button type="button" class="link" key={`${name}${idx}`} role="option" aria-selected={on} onMouseMove={() => setSel(keys[idx] ?? null)} onClick={e => run(r, e.ctrlKey || e.metaKey)} style={{ display: 'flex', alignItems: 'center', gap: 10, height: 38, padding: '0 10px', borderRadius: 'var(--radius-md)', background: on ? 'var(--selected)' : 'transparent' }}>
                    <span style={{ width: 22, textAlign: 'center', color: r.color, fontWeight: 700 }}>{r.glyph}</span>
                    <span class="ellipsis grow">
                      <Hit text={r.text} q={q.trim()} /> <span class="sub">{r.sub}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
        <footer style={{ color: 'var(--sub)', fontSize: 'var(--text-sm)', padding: '10px 16px' }}>
          <span>Ctrl+Enter opens an agent in its own window</span>
          <span class="grow" />
          <span>Agents, PRs, tickets, todos, settings and actions</span>
        </footer>
      </div>
    </>
  )
}
