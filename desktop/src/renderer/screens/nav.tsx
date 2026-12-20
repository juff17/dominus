import { PAGES } from '../../../../backend/settings/pages.ts'
import { GEAR, artPath } from '../../gear.ts'
import { Dialog, Screen, Sidebar, act, go, openDialog, openWhenListed, toggleSidebar, useApi, useIdempotencyKey, useLive, useNav } from '../api.ts'
import { useRef, useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { ICON, Icon } from '../ui.tsx'
import { PopKind, popAddress } from '../../main/popaddress.ts'
import { popClicks, popOut } from '../windows.ts'
import { useUnseenDrafts } from './drafts.tsx'
import { useWatching } from './logs/reports.ts'

const GEAR_PATH = artPath(GEAR)

const Tone = { Peach: 'peach', Rose: 'rose', Note: 'note', Grey: 'grey' } as const
type Tone = (typeof Tone)[keyof typeof Tone]
type Badge = { n: number; text: ComponentChildren; tone: Tone; label?: string }
const MAX_SHUT_COUNT = 99
const TONE: Record<Tone, [string, string]> = {
  peach: ['var(--warn-fill)', 'var(--warn)'],
  rose: ['var(--watch-fill)', 'var(--watch)'],
  note: ['var(--note-fill)', 'var(--note)'],
  grey: ['var(--raised)', 'var(--sub)'],
}
const GROUPS = [...new Set(PAGES.map(p => p.group))]
const count = (n = 0, tone: Tone = Tone.Grey, mark = ''): Badge[] => (n ? [{ n, text: mark ? `${mark} ${n}` : n, tone }] : [])

function popFor(page: Screen): (() => void) | null {
  const address = popAddress({ kind: PopKind.Page, page })
  return address && (() => popOut(address))
}

export function Nav() {
  const { snapshot, isUp } = useLive()
  const { route, sidebar } = useNav()
  const shut = sidebar === Sidebar.Shut
  const c = snapshot?.counts
  const needs = (c?.needs ?? 0) + (snapshot?.untrusted?.length ?? 0)
  const todoOpen = useTodoCount()
  const draftsReady = useUnseenDrafts()
  const watching = useWatching()
  const toApprove = snapshot?.proposals.length ?? 0
  const hubNeeds = needs + (c?.proposals ?? 0)
  const badges: Partial<Record<Screen, Badge[]>> = {
    hub: count(hubNeeds, Tone.Peach),
    board: count(needs, Tone.Peach, '▲'),
    session: count(snapshot?.agents.filter(a => a.lane !== null).length),
    logs: watching.needs ? count(watching.needs, Tone.Peach, '▲') : count(watching.running, Tone.Rose, '◉'),
    monitors: [...count(c?.watching, Tone.Rose, '◉'), ...(toApprove ? [{ n: toApprove, text: `▲ ${toApprove}`, tone: Tone.Peach, label: `${toApprove} to approve` }] : [])],
    approvals: [...count(c?.proposals, Tone.Peach), ...(c?.notes ? [{ n: c.notes, text: <NoteCount n={c.notes} />, tone: Tone.Note, label: `${c.notes} ${c.notes === 1 ? 'note' : 'notes'} from your agents` }] : [])],
    tickets: count(draftsReady, Tone.Note),
    todo: count(todoOpen),
  }
  const item = (key: Screen, label: string) => {
    const on = route.screen === key
    const own = badges[key] ?? []
    return (
      <button type="button" key={key} class="link item" aria-current={on ? 'page' : undefined} aria-label={label} title={label} {...popClicks(popFor(key), () => void go({ screen: key }))} data-screen={key}>
        <Icon d={ICON[key]} />
        {!shut && <span class="grow ellipsis">{label}</span>}
        {!shut &&
          own.map(b => (
            <span key={b.tone} class="badge" title={b.label} style={{ background: TONE[b.tone][0], color: TONE[b.tone][1] }}>
              {b.text}
            </span>
          ))}
        {shut &&
          own.map(b => (
            <span key={b.tone} class="shut-count" aria-hidden="true" style={{ background: TONE[b.tone][1] }}>
              {b.n > MAX_SHUT_COUNT ? `${MAX_SHUT_COUNT}+` : b.n}
            </span>
          ))}
      </button>
    )
  }
  return (
    <nav aria-label="Dominus" class={`nav ${shut ? 'shut' : 'open'}`}>
      <div class="brand">
        <svg width="28" height="28" viewBox="-2 -2 28 28" aria-hidden="true" style={{ flexShrink: 0, fill: 'var(--accent)' }}>
          <path d={GEAR_PATH} />
        </svg>
        {!shut && (
          <span class="grow" style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontWeight: 700, fontSize: 'var(--text-lg)' }}>Dominus</span>
            <span style={{ fontSize: 'var(--text-xs)' }} class="sub" data-testid="connection">
              <span style={{ color: isUp ? 'var(--ok)' : 'var(--danger)' }}>●</span> {isUp ? 'live' : 'connecting…'}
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
      <button type="button" class="link search" aria-label="Search or run" title="Search or run" onClick={() => openDialog(Dialog.Palette)}>
        <Icon d={ICON.search} size={16} width={2} />
        {!shut && <span class="grow">Search or run…</span>}
      </button>
      <div class="starts">
        <button type="button" class="new" aria-label="New agent" title="New agent" onClick={() => openDialog(Dialog.NewAgent, {})}>
          <Icon d={ICON.plus} size={16} width={2.5} />
          {!shut && <span>New agent</span>}
        </button>
        <NewSession shut={shut} />
      </div>
      {GROUPS.map(name => (
        <div key={name} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {shut ? <span class="rule" aria-hidden="true" /> : <span class="group-name">{name}</span>}
          {PAGES.filter(p => p.group === name).map(p => item(p.id, p.label))}
        </div>
      ))}
      <div style={{ flex: 1 }} />
      {item(Screen.Settings, 'Settings')}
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
