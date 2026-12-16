import { GEAR, artPath } from '../../gear.ts'
import { type Screen, act, go, openDialog, openWhenListed, toggleSidebar, useApi, useIdempotencyKey, useLive, useNav } from '../api.ts'
import { useRef, useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { ICON, Icon, NOTE } from '../ui.tsx'
import { useUnseenDrafts } from './drafts.tsx'

const GEAR_PATH = artPath(GEAR)

type Tone = 'peach' | 'rose' | 'note' | 'grey'
type Badge = { text: ComponentChildren; tone: Tone; label?: string }
const TONE: Record<Tone, [string, string]> = {
  peach: ['rgba(255, 160, 77, 0.16)', 'var(--peach)'],
  rose: ['rgba(217, 139, 196, 0.16)', 'var(--rose)'],
  note: [NOTE.badge, NOTE.color],
  grey: ['var(--surface0)', 'var(--subtext0)'],
}

export function Nav() {
  const { snapshot, isUp } = useLive()
  const { route, sidebar } = useNav()
  const shut = sidebar === 'shut'
  const c = snapshot?.counts
  const todoOpen = useTodoCount()
  const draftsReady = useUnseenDrafts()
  const item = (key: Screen, label: string, icon: string, badge: string, tone: Tone = 'grey', more: Badge[] = []) => {
    const on = route.screen === key
    const badges = [...(badge ? [{ text: badge, tone }] : []), ...more]
    return (
      <button type="button" key={key} class="link item" aria-current={on ? 'page' : undefined} aria-label={label} title={label} onClick={() => go({ screen: key })} data-screen={key}>
        <Icon d={icon} />
        {!shut && <span class="grow ellipsis">{label}</span>}
        {!shut &&
          badges.map(b => (
            <span key={b.tone} class="badge" title={b.label} style={{ background: TONE[b.tone][0], color: TONE[b.tone][1] }}>
              {b.text}
            </span>
          ))}
        {shut && badges.map((b, i) => <span key={b.tone} class="dot" aria-hidden="true" style={{ background: TONE[b.tone][1], right: 10 + i * 9 }} />)}
      </button>
    )
  }
  const groups: [string, ReturnType<typeof item>[]][] = [
    [
      'AGENTS',
      [
        item('board', 'Board', ICON.board, c?.needs ? `▲ ${c.needs}` : '', 'peach'),
        item('session', 'Sessions', ICON.session, snapshot ? String(snapshot.agents.filter(a => a.lane !== null).length || '') : ''),
      ],
    ],
    [
      'WATCH',
      [
        item('monitors', 'Monitors', ICON.monitors, c?.watching ? `◉ ${c.watching}` : '', 'rose'),
        item('approvals', 'Approvals', ICON.approvals, c?.proposals ? String(c.proposals) : '', 'peach', c?.notes ? [{ text: <NoteCount n={c.notes} />, tone: 'note', label: `${c.notes} ${c.notes === 1 ? 'note' : 'notes'} from your agents` }] : []),
      ],
    ],
    ['WORK', [item('tickets', 'Tickets', ICON.tickets, draftsReady ? String(draftsReady) : '', 'note'), item('todo', 'Todo', ICON.todo, todoOpen ? String(todoOpen) : ''), item('diagrams', 'Diagrams', ICON.diagrams, ''), item('automations', 'Automations', ICON.automations, '')]],
  ]
  return (
    <nav aria-label="Dominus" class={`nav ${shut ? 'shut' : 'open'}`}>
      <div class="brand">
        <svg width="28" height="28" viewBox="-2 -2 28 28" aria-hidden="true" style={{ flexShrink: 0, fill: 'var(--patina)' }}>
          <path d={GEAR_PATH} />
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
      <div class="starts">
        <button type="button" class="new" aria-label="New agent" title="New agent" onClick={() => openDialog('newAgent', {})}>
          <Icon d={ICON.plus} size={16} width={2.5} />
          {!shut && <span>New agent</span>}
        </button>
        <NewSession shut={shut} />
      </div>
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

function NewSession({ shut }: { shut: boolean }) {
  const { snapshot } = useLive()
  const [busy, setBusy] = useState(false)
  const sending = useRef(false)
  const keyOf = useIdempotencyKey()
  const start = async () => {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    const before = new Set(snapshot?.agents.map(a => a.id))
    const res = await act('POST', '/v1/sessions', {}, keyOf({}))
    sending.current = false
    setBusy(false)
    if (res.isOk) openWhenListed(before, res.body)
  }
  return (
    <button type="button" class="new-session" aria-label="New session" title="New session" disabled={busy} onClick={() => void start()}>
      <Icon d={ICON.terminal} size={16} width={2.2} />
      {!shut && <span>{busy ? 'Starting…' : 'New session'}</span>}
    </button>
  )
}

function NoteCount({ n }: { n: number }) {
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
      <Icon d={ICON.note} size={11} width={2.4} />
      {n}
    </span>
  )
}

function useTodoCount(): number {
  const { data } = useApi<{ todos: { doneAt: number | null }[] }>('/v1/todos?done=false')
  return data ? data.todos.filter(t => !t.doneAt).length : 0
}
