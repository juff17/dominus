// Search or run: agents, monitors, PRs, tickets, todos, settings and
// actions, found by what you type.

import { useState } from 'preact/hooks'
import { act, ask, go, openAgent, openDialog, say, useApi, useLive } from '../api.ts'
import { autoFocus, Hit, ICON, Icon, Scrim, STATE } from '../ui.tsx'
import { nameOf, whereOf } from './board.tsx'

// `id` is what the row is (an agent's id, a monitor's key, a todo's id), which
// stays while its text changes (an agent's current tool, a monitor's event).
type Row = { id: string; glyph: string; color: string; text: string; sub: string; run: () => void }
type Prs = { prs: { forge: string; repo: string; number: number; title: string; url: string }[] }
type Todos = { todos: { id: string; title: string; repo: string; doneAt: number | null }[] }
type Tickets = { tickets: { key: string; title: string }[] }
type SettingsView = { sections: { id: string; name: string; rows: { key?: string; label?: string; head?: string }[] }[] }

// As the hub does (services/agents.ts restartAllCheck): asks first, and
// restarts only those it named, not one stopped since.
async function restartStopped(agents: readonly { id: string; isStopped: boolean; jobId: string | null; isWatcher: boolean }[]): Promise<void> {
  const ids = agents.filter(a => a.isStopped && a.jobId && !a.isWatcher).map(a => a.id)
  if (!ids.length) return say({ isOk: false, message: 'No background agent is stopped' })
  const text = ids.length === 1 ? 'Restart the stopped background agent?' : `Restart all ${ids.length} stopped background agents?`
  if (await ask(text, 'Restart')) await act('POST', '/v1/agents/restart-stopped', { agentIds: ids })
}

export function Palette() {
  const { snapshot } = useLive()
  const [q, setQ] = useState('')
  // The highlighted row by what it is, not where it is: the lists change
  // under it (an agent ends, the PRs load), and Enter must run the row the
  // user picked. null is the first row.
  const [sel, setSel] = useState<string | null>(null)
  const prs = useApi<Prs>('/v1/prs')
  const todos = useApi<Todos>('/v1/todos?done=false')
  const tickets = useApi<Tickets>('/v1/tickets')
  const settings = useApi<SettingsView>('/v1/settings')
  const ql = q.trim().toLowerCase()
  const has = (...s: string[]) => !ql || s.some(x => x.toLowerCase().includes(ql))
  const close = () => openDialog(null)
  const groups: [string, Row[]][] = [
    [
      'AGENTS',
      (snapshot?.agents ?? [])
        .filter(a => !a.isWatcher && has(nameOf(a), a.repo, a.prompt))
        .map(a => {
          const s = a.isStopped ? STATE.stopped : STATE[a.state]
          return { id: a.id, glyph: s.glyph, color: s.color, text: nameOf(a), sub: `${whereOf(a)} · ${a.cmd || a.prompt.split('\n')[0]}`, run: () => openAgent(a) }
        }),
    ],
    [
      'MONITORS AND PRS',
      [
        ...(snapshot?.agents ?? []).flatMap(a =>
          a.monitors.filter(m => m.state !== 'ended' && has(m.description, a.repo)).map(m => ({ id: m.key, glyph: '◉', color: 'var(--rose)', text: m.description, sub: m.event?.line ?? '', run: () => go({ screen: 'monitors', id: m.key }) })),
        ),
        ...(prs.data?.prs ?? []).filter(p => has(p.title, p.repo, `#${p.number}`)).map(p => ({ id: p.url, glyph: '⎇', color: 'var(--mauve)', text: `${p.repo} #${p.number} · ${p.title}`, sub: p.forge, run: () => go({ screen: 'monitors', tab: 'prs' }) })),
      ],
    ],
    ['TICKETS', (tickets.data?.tickets ?? []).filter(t => has(t.key, t.title)).map(t => ({ id: t.key, glyph: '◇', color: 'var(--sky)', text: `${t.key} · ${t.title}`, sub: '', run: () => go({ screen: 'tickets', id: t.key }) }))],
    ['TODOS', (todos.data?.todos ?? []).filter(t => !t.doneAt && has(t.title, t.repo)).map(t => ({ id: t.id, glyph: '☐', color: 'var(--yellow)', text: t.title, sub: t.repo, run: () => go({ screen: 'todo', id: t.id }) }))],
    [
      'ACTIONS',
      [
        { id: 'new-agent', glyph: '+', color: 'var(--patina)', text: q.trim() ? `New agent: ${q.trim()}` : 'New agent', sub: '', run: () => openDialog('newAgent', { prompt: q.trim() }) },
        { id: 'logs', glyph: '◉', color: 'var(--rose)', text: 'Watch logs', sub: 'Monitors › Log watcher', run: () => go({ screen: 'monitors', tab: 'logs' }) },
        { id: 'pipelines', glyph: '⏸', color: 'var(--peach)', text: 'Pipelines', sub: 'Monitors › Pipelines', run: () => go({ screen: 'monitors', tab: 'pipelines' }) },
        { id: 'approvals', glyph: '↑', color: 'var(--peach)', text: 'Approvals', sub: `${snapshot?.counts.proposals ?? 0} waiting`, run: () => go({ screen: 'approvals' }) },
        { id: 'restart', glyph: '↻', color: 'var(--blue)', text: 'Restart stopped agents', sub: '', run: () => void restartStopped(snapshot?.agents ?? []) },
      ].filter(r => !ql || r.text.toLowerCase().includes(ql) || r.text.startsWith('New agent')),
    ],
    [
      'SETTINGS',
      (settings.data?.sections ?? []).flatMap(s => s.rows.filter(r => r.key && r.label && ql && has(r.label, s.name)).map(r => ({ id: `${s.id}:${r.key}`, glyph: '⚙', color: 'var(--overlay2)', text: `Settings › ${s.name} › ${r.label}`, sub: '', run: () => go({ screen: 'settings', id: s.id }) }))),
    ],
  ]
  const shown = groups.map(([name, rows]) => [name, rows.slice(0, 6)] as [string, Row[]]).filter(([, rows]) => rows.length)
  const keyOf = (name: string, r: Row) => `${name}\0${r.id}`
  const keys = shown.flatMap(([name, rows]) => rows.map(r => keyOf(name, r)))
  const flat = shown.flatMap(([, rows]) => rows)
  const at = Math.max(0, sel === null ? 0 : keys.indexOf(sel))
  const run = (r: Row | undefined) => {
    if (!r) return
    close()
    r.run()
  }
  let i = -1
  return (
    <>
      <Scrim close={close} style={{ backdropFilter: 'none', background: 'rgba(5, 6, 6, 0.55)' }} />
      <div role="dialog" aria-modal="true" aria-label="Search or run" class="dialog" style={{ top: 110, transform: 'translateX(-50%)', width: 'min(660px, 92vw)', maxHeight: 'calc(100vh - 130px)' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', borderBottom: '1px solid var(--surface0)' }}>
          <Icon d={ICON.search} color="var(--patina)" width={2} />
          <input
            aria-label="Search or run"
            ref={autoFocus}
            value={q}
            onInput={e => {
              setQ((e.target as HTMLInputElement).value)
              setSel(null)
            }}
            onKeyDown={e => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSel(keys[Math.min(at + 1, flat.length - 1)] ?? null)
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSel(keys[Math.max(at - 1, 0)] ?? null)
              } else if (e.key === 'Enter') run(flat[at])
            }}
            style={{ flex: 1, border: 0, background: 'transparent', font: '16px var(--font-ui)', outline: 'none' }}
          />
        </label>
        <div class="stack" role="listbox" aria-label="Results" style={{ display: 'flex', flexDirection: 'column', padding: 6, flex: '0 1 auto', minHeight: 0, maxHeight: 560, overflow: 'auto' }}>
          {shown.map(([name, rows]) => (
            <div key={name} style={{ display: 'flex', flexDirection: 'column' }}>
              <span class="sub" style={{ padding: '10px 10px 4px', fontSize: 11, fontWeight: 600, letterSpacing: '.06em' }}>
                {name}
              </span>
              {rows.map(r => {
                i++
                const on = i === at
                const idx = i
                return (
                  <button type="button" class="link" key={`${name}${idx}`} role="option" aria-selected={on} onMouseEnter={() => setSel(keys[idx] ?? null)} onClick={() => run(r)} style={{ display: 'flex', alignItems: 'center', gap: 10, height: 38, padding: '0 10px', borderRadius: 8, background: on ? '#1f2625' : 'transparent' }}>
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
        <footer style={{ color: 'var(--subtext0)', fontSize: 12, padding: '10px 16px' }}>
          <span class="grow" />
          <span>Agents, PRs, tickets, todos, settings and actions</span>
        </footer>
      </div>
    </>
  )
}
