// The sidebar: search, New agent, the screens in three groups, Settings.
// It folds to 64px of icons; Session opens with it folded.

import { type Screen, go, openDialog, toggleSidebar, useApi, useLive, useNav } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'

type Tone = 'peach' | 'rose' | 'grey'
const TONE: Record<Tone, [string, string]> = {
  peach: ['rgba(255, 160, 77, 0.16)', 'var(--peach)'],
  rose: ['rgba(217, 139, 196, 0.16)', 'var(--rose)'],
  grey: ['var(--surface0)', 'var(--subtext0)'],
}

export function Nav() {
  const { snapshot, isUp } = useLive()
  const { route, sidebar } = useNav()
  const shut = sidebar === 'shut'
  const c = snapshot?.counts
  const todoOpen = useTodoCount()
  const item = (key: Screen, label: string, icon: string, badge: string, tone: Tone = 'grey') => {
    const on = route.screen === key
    const [bg, color] = TONE[tone]
    return (
      <button type="button" key={key} class="link item" aria-current={on ? 'page' : undefined} aria-label={label} title={label} onClick={() => go({ screen: key })} data-screen={key}>
        <Icon d={icon} />
        {!shut && <span class="grow">{label}</span>}
        {badge && !shut && (
          <span class="badge" style={{ background: bg, color }}>
            {badge}
          </span>
        )}
        {badge && shut && <span class="dot" aria-hidden="true" style={{ background: color }} />}
      </button>
    )
  }
  const groups: [string, ReturnType<typeof item>[]][] = [
    [
      'AGENTS',
      [
        item('board', 'Board', ICON.board, c?.needs ? `▲ ${c.needs}` : '', 'peach'),
        item('session', 'Sessions', ICON.session, snapshot ? String(snapshot.agents.filter(a => !a.isWatcher).length || '') : ''),
      ],
    ],
    [
      'WATCH',
      [
        item('monitors', 'Monitors', ICON.monitors, c?.watching ? `◉ ${c.watching}` : '', 'rose'),
        item('approvals', 'Approvals', ICON.approvals, c?.proposals ? String(c.proposals) : '', 'peach'),
      ],
    ],
    ['WORK', [item('tickets', 'Tickets', ICON.tickets, ''), item('todo', 'Todo', ICON.todo, todoOpen ? String(todoOpen) : ''), item('diagrams', 'Diagrams', ICON.diagrams, '')]],
  ]
  return (
    <nav aria-label="Dominus" class={`nav ${shut ? 'shut' : 'open'}`}>
      <div class="brand">
        <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" style={{ flexShrink: 0, fill: 'none', stroke: 'var(--patina)', strokeWidth: 2, strokeLinecap: 'round' }}>
          <circle cx="14" cy="14" r="8.5" />
          <path d="M14 2.5v3M14 22.5v3M2.5 14h3M22.5 14h3M5.9 5.9l2.1 2.1M20 20l2.1 2.1M5.9 22.1L8 20M20 8l2.1-2.1" />
          <path d="M11.5 10h2.2a4 4 0 0 1 0 8h-2.2z" />
        </svg>
        {!shut && (
          <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontWeight: 700, fontSize: 15 }}>Dominus</span>
            <span style={{ fontSize: 11 }} class="sub" data-testid="connection">
              <span style={{ color: isUp ? 'var(--green)' : 'var(--red)' }}>●</span> {isUp ? 'live' : 'connecting…'}
            </span>
          </span>
        )}
        <button type="button" class="icon-btn" aria-label={shut ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!shut} title={shut ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleSidebar}>
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }}>
            <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
            <path d="M9 4.5v15" />
            <path d={shut ? 'M13 10l2 2-2 2' : 'M16 10l-2 2 2 2'} />
          </svg>
        </button>
      </div>
      <button type="button" class="link search" aria-label="Search or run" title="Search or run" onClick={() => openDialog('palette')}>
        <Icon d={ICON.search} size={16} width={2} />
        {!shut && <span class="grow">Search or run…</span>}
      </button>
      <button type="button" class="new" aria-label="New agent" title="New agent" onClick={() => openDialog('newAgent', {})}>
        <Icon d={ICON.plus} size={16} width={2.5} />
        {!shut && <span>New agent</span>}
      </button>
      {groups.map(([name, items]) => (
        <div key={name} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {shut ? <span class="rule" aria-hidden="true" /> : <span class="group-name">{name}</span>}
          {items}
        </div>
      ))}
      <div style={{ flex: 1 }} />
      {item('settings', 'Settings', ICON.settings, '')}
    </nav>
  )
}

// Open todos, for the badge: the snapshot doesn't carry them.
function useTodoCount(): number {
  const { data } = useApi<{ todos: { doneAt: number | null }[] }>('/v1/todos?done=false')
  return data ? data.todos.filter(t => !t.doneAt).length : 0
}
