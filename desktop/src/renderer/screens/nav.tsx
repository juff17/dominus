import type { PageId } from '../../../../backend/settings/pages.ts'
import { GEAR, artPath } from '../../gear.ts'
import { Dialog, type Screen, act, go, openDialog, openWhenListed, useApi, useIdempotencyKey, useLive, useNav } from '../api.ts'
import { useRef, useState } from 'preact/hooks'
import { Tone } from '../states.ts'
import { PopKind, popAddress } from '../../main/popaddress.ts'
import { popClicks, popOut } from '../windows.ts'
import { NAV_PAGES, SETTINGS } from '../navpages.ts'
import { flipPage, settleSidebar, toggleEditing, toggleSidebar, useSidebar } from '../sidebar.ts'
import { useAdjust, useDom, useSync } from '../effects.ts'
import { Button, IconButton, classes } from '../button.tsx'
import { Glyph, ICON, Icon } from '../icons.tsx'
import { autoFocus, useClickAway, useEscape } from '../ui.tsx'
import { Queue, QueueRail } from './queue.tsx'
import { useUnseenDrafts } from './drafts.tsx'
import { useWatching } from './logs/reports.ts'

const GEAR_PATH = artPath(GEAR)

type Count = { n: number; tone?: Tone; says?: string }
const MOST = 99
const most = (n: number): string => (n > MOST ? `${MOST}+` : `${n}`)
const firstOf = (...counts: Count[]): Count | undefined => counts.find(c => c.n > 0)

function popFor(page: Screen): (() => void) | null {
  const address = popAddress({ kind: PopKind.Page, page })
  return address && (() => popOut(address))
}

function useCounts(): Partial<Record<Screen, Count>> {
  const { snapshot } = useLive()
  const watching = useWatching()
  const todos = useTodoCount()
  const drafts = useUnseenDrafts()
  const c = snapshot?.counts
  const needs = (c?.needs ?? 0) + (snapshot?.untrusted?.length ?? 0)
  const toApprove = snapshot?.proposals.length ?? 0
  const notes = c?.notes ?? 0
  return {
    hub: firstOf({ n: needs + (c?.proposals ?? 0), tone: Tone.Warn }),
    board: firstOf({ n: needs, tone: Tone.Warn }),
    session: firstOf({ n: snapshot?.agents.filter(a => a.lane !== null).length ?? 0 }),
    logs: firstOf({ n: watching.needs, tone: Tone.Warn }, { n: watching.running, tone: Tone.Watch }),
    monitors: firstOf({ n: toApprove, tone: Tone.Warn, says: `${toApprove} to approve` }, { n: c?.watching ?? 0, tone: Tone.Watch }),
    approvals: firstOf({ n: c?.proposals ?? 0, tone: Tone.Warn }, { n: notes, tone: Tone.Note, says: `${notes} ${notes === 1 ? 'note' : 'notes'} from your agents` }),
    tickets: firstOf({ n: drafts, tone: Tone.Note }),
    todo: firstOf({ n: todos }),
  }
}

export function Nav() {
  const { isOpen, isCovering } = useSidebar()
  const me = useRef<HTMLElement>(null)
  const { visits } = useNav()
  useClickAway(me, isCovering, settleSidebar)
  useEscape(settleSidebar)
  useSync(() => {
    settleSidebar()
    return null
  }, [visits])
  const toggle = <IconButton icon={ICON.sidebar} data-keeps-panel label={isOpen ? 'Collapse sidebar' : 'Expand sidebar'} aria-expanded={isOpen} onClick={toggleSidebar} />
  return (
    <>
      {isCovering && <div class="nav-room" />}
      <nav ref={me} aria-label="Dominus" class={`nav ${isOpen ? 'open' : 'shut'}${isCovering ? ' covers' : ''}`}>
        <div class="brand">
          <svg width="22" height="22" viewBox="-2 -2 28 28" aria-hidden="true" class="brand-mark">
            <path d={GEAR_PATH} />
          </svg>
          {isOpen && <BrandName />}
          {isOpen && toggle}
        </div>
        {!isOpen && toggle}
        <button type="button" class="link search" data-keeps-panel aria-label="Search or run" title="Search or run" onClick={() => openDialog(Dialog.Palette)}>
          <Icon d={ICON.search} size={16} width={2} />
          {isOpen && <span class="grow ellipsis">Search or run…</span>}
          {isOpen && <span class="search-key">Ctrl K</span>}
        </button>
        <div class="starts">
          <Button kind="main" size="big" icon={ICON.plus} data-keeps-panel aria-label="New agent" title="New agent" onClick={() => openDialog(Dialog.NewAgent, {})}>
            {isOpen && 'New agent'}
          </Button>
          <NewSession />
        </div>
        <Pages />
        {isOpen ? <Queue /> : <QueueRail />}
      </nav>
    </>
  )
}

function BrandName() {
  const { snapshot, isUp } = useLive()
  return (
    <span class="grow brand-text">
      <span class="brand-name">Dominus</span>
      <span class="sub tiny ellipsis" data-testid="connection">
        <span class="in-tone" data-tone={isUp ? Tone.Ok : Tone.Danger}>
          <Glyph mark="●" size={10} />
        </span>
        {isUp ? 'live' : snapshot ? 'reconnecting…' : 'connecting…'}
      </span>
    </span>
  )
}

function Pages() {
  const { isEditing, removed } = useSidebar()
  const [moved, setMoved] = useState<PageId | null>(null)
  useAdjust(() => {
    if (!isEditing) setMoved(null)
  }, [isEditing])
  const editButton = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(isEditing)
  useDom(
    editButton,
    el => {
      if (wasEditing.current && !isEditing && document.activeElement === document.body) el.focus()
      wasEditing.current = isEditing
    },
    [isEditing],
  )
  const flip = (id: PageId) => {
    setMoved(id)
    flipPage(id)
  }
  const isRemoved = (id: Screen) => removed.some(r => r === id)
  const gone = NAV_PAGES.filter(p => isRemoved(p.id))
  return (
    <>
      <div class="nav-pages">
        {isEditing ? NAV_PAGES.filter(p => !isRemoved(p.id)).map(p => <EditTile key={p.id} page={p} flip={flip} isMoved={moved === p.id} />) : <PageTiles isRemoved={isRemoved} />}
        <button type="button" key="edit" ref={editButton} class="link item" aria-label={isEditing ? 'Done editing pages' : 'Edit pages'} title={isEditing ? 'Done' : 'Add or remove pages'} onClick={toggleEditing}>
          <Icon d={isEditing ? ICON.check : ICON.grid} />
          <span class="item-name">{isEditing ? 'Done' : 'Edit'}</span>
        </button>
      </div>
      {isEditing && (
        <section class="nav-removed" aria-label="Removed pages">
          <h2>Removed</h2>
          {gone.length ? (
            <div class="nav-pages">
              {gone.map(p => (
                <EditTile key={p.id} page={p} flip={flip} isMoved={moved === p.id} isRemoved />
              ))}
            </div>
          ) : (
            <p>Click a page to remove it from the sidebar.</p>
          )}
        </section>
      )}
    </>
  )
}

function PageTiles({ isRemoved }: { isRemoved: (id: Screen) => boolean }) {
  const { route } = useNav()
  const counts = useCounts()
  return (
    <>
      {NAV_PAGES.filter(p => !isRemoved(p.id)).map(({ id, label }) => {
        const count = counts[id]
        return (
          <button type="button" key={id} class="link item" aria-current={route.screen === id ? 'page' : undefined} aria-label={label} title={count?.says ? `${label}: ${count.says}` : label} {...popClicks(popFor(id), () => void go({ screen: id }))} data-screen={id}>
            <Icon d={ICON[id]} />
            <span class="item-name">{label}</span>
            {count && (
              <span class="nav-count" data-tone={count.tone}>
                {most(count.n)}
              </span>
            )}
          </button>
        )
      })}
    </>
  )
}

type EditTileProps = { page: (typeof NAV_PAGES)[number]; flip: (id: PageId) => void; isMoved: boolean; isRemoved?: boolean }

function EditTile({ page: { id, label }, flip, isMoved, isRemoved }: EditTileProps) {
  if (id === SETTINGS)
    return (
      <button type="button" class="link item" aria-label={label} title="Settings always stays" disabled>
        <Icon d={ICON[id]} />
        <span class="item-name">{label}</span>
      </button>
    )
  const name = `${isRemoved ? 'Add' : 'Remove'} ${label}`
  return (
    <button type="button" ref={isMoved ? autoFocus : undefined} class={classes('link item', !isRemoved && 'removable')} aria-label={name} title={name} onClick={() => flip(id)}>
      <Icon d={ICON[id]} />
      <span class="item-name">{label}</span>
      <span class="nav-mark">
        <Icon d={isRemoved ? ICON.plus : ICON.close} size={10} width={3} />
      </span>
    </button>
  )
}

function NewSession() {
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
  return <Button size="big" icon={ICON.terminal} aria-label="New session" title={busy ? 'Starting…' : 'New session'} disabled={busy} onClick={() => void start()} />
}

function useTodoCount(): number {
  const { data } = useApi<{ todos: { doneAt: number | null }[] }>('/v1/todos?done=false')
  return data ? data.todos.filter(t => !t.doneAt).length : 0
}
