import { useEffect, useRef, useState } from 'preact/hooks'
import { PAGES } from '../../../../backend/settings/pages.ts'
import { type PopAddress, PopKind, PopTab, popHash } from '../../main/popaddress.ts'
import type { OpenWindow } from '../../main/windows.ts'
import { type Agent, D, Screen, State, popped, useLive, useNav } from '../api.ts'
import { STATE } from '../states.ts'
import { Empty, ICON, Icon, useEscape } from '../ui.tsx'
import { claimTab, popOut, takeTerminal, useDesk } from '../windows.ts'
import { Agentview } from './session.tsx'
import { WinButtons } from './winbuttons.tsx'

type PopPage = Extract<PopAddress, { kind: typeof PopKind.Page }>['page']
const TAB_NAME: Record<PopTab, string> = { terminal: 'Terminal', shell: 'Shell', changes: 'Changes', diagrams: 'Diagrams' }
const pageName = (page: string): string => PAGES.find(p => p.id === page)?.label ?? page
const lookOf = (a: Agent) => (a.isStopped ? STATE.stopped : STATE[a.state])

export function PopButton({ onClick, name }: { onClick: () => void; name: string }) {
  return (
    <button type="button" class="icon-btn" aria-label={`Open ${name} in its own window`} title="Open in its own window" onClick={onClick}>
      <Icon d={ICON.popOut} size={14} width={2} />
    </button>
  )
}

export function PopPageButton({ page }: { page: PopPage }) {
  if (popped) return null
  return <PopButton name={pageName(page)} onClick={() => popOut({ kind: PopKind.Page, page })} />
}

const goBack = (route: Parameters<ReturnType<typeof D>['win']['showMain']>[0]) => {
  D().win.showMain(route)
  D().win.close()
}

function useTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} — Dominus`
  }, [title])
}

function PopBar({ glyph, title, back }: { glyph: preact.ComponentChildren; title: string; back: () => void }) {
  return (
    <header class="titlebar pop-bar" data-testid="titlebar">
      <span class="pop-title">
        {glyph}
        <b class="ellipsis" data-testid="pop-title">
          {title}
        </b>
      </span>
      <div class="win-btns">
        <button type="button" class="win-btn on" aria-label="Bring it back to the main window" title="Bring it back to the main window" onClick={back}>
          <Icon d={ICON.back} size={15} />
        </button>
        <WinButtons />
      </div>
    </header>
  )
}

export function PopSession({ id, first }: { id: string; first: PopTab }) {
  const { snapshot } = useLive()
  const [tab, setTab] = useState<PopTab>(first)
  const last = useRef<Agent | null>(null)
  const live = snapshot?.agents.find(x => x.id === id)
  if (live) last.current = live
  const shown = live ?? (tab === PopTab.Shell ? last.current : null)
  const known = live ?? last.current
  const title = known?.title ?? 'Session'
  const look = known ? lookOf(known) : null
  useTitle(`${title} · ${TAB_NAME[tab]}`)
  const onTab = (next: PopTab) => {
    claimTab(id, next)
    setTab(next)
    history.replaceState(null, '', `#${popHash({ kind: PopKind.Agent, id, tab: next })}`)
    D().win.at(next)
  }
  return (
    <>
      <PopBar
        glyph={
          <span aria-hidden="true" style={{ color: look?.color, fontSize: 'var(--text-xs)' }}>
            {look?.glyph}
          </span>
        }
        title={title}
        back={() => goBack({ screen: Screen.Session, agentId: id, tab })}
      />
      <PopBody>
        {shown ? (
          <Agentview a={shown} tab={tab} ended={!live} onTab={onTab} />
        ) : snapshot ? (
          <Empty>
            <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
              This agent has ended.
              <button type="button" class="b b-line" onClick={() => D().win.close()}>
                Close window
              </button>
            </span>
          </Empty>
        ) : (
          <Empty>Connecting to dominusd…</Empty>
        )}
      </PopBody>
    </>
  )
}

export function PopPage({ page, children }: { page: PopPage; children: preact.ComponentChildren }) {
  const { route } = useNav()
  useTitle(pageName(page))
  return (
    <>
      <PopBar glyph={<Icon d={ICON[page]} size={15} color="var(--dim)" />} title={pageName(page)} back={() => goBack({ screen: route.screen, agentId: route.agentId, tab: route.tab, id: route.id })} />
      <PopBody>{children}</PopBody>
    </>
  )
}

const PopBody = ({ children }: { children: preact.ComponentChildren }) => (
  <div class="screen pop-body" data-testid="pop-body">
    {children}
  </div>
)

export function Elsewhere({ agentId, at, isShown }: { agentId: string; at: OpenWindow; isShown: boolean }) {
  const where = !at.address ? 'in the main window' : at.address.kind === PopKind.Agent ? 'in its own window' : `in the ${pageName(at.address.page)} window`
  const isOwn = at.address?.kind === PopKind.Agent
  return (
    <div class="term elsewhere" hidden={!isShown} data-testid="elsewhere">
      <span>This terminal is open {where}.</span>
      <span style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
        <button type="button" class="b b-line" onClick={() => D().win.show(at.id)}>
          <Icon d={ICON.popOut} size={14} width={2} />
          Show window
        </button>
        <button type="button" class="b b-line" onClick={() => (isOwn ? D().win.closePopout(at.id) : takeTerminal(agentId))}>
          <Icon d={ICON.back} size={14} width={2} />
          {isOwn ? 'Bring it back' : 'Show it here'}
        </button>
      </span>
    </div>
  )
}

export function WindowsMenu() {
  const { open } = useDesk()
  const { snapshot } = useLive()
  const [isOpen, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEscape(() => setOpen(false))
  useEffect(() => {
    if (!isOpen) return
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [isOpen])
  const pops = open.filter(w => w.address)
  useEffect(() => {
    if (!pops.length) setOpen(false)
  }, [pops.length])
  if (!pops.length) return null
  const pick = (run: () => void) => () => {
    setOpen(false)
    run()
  }
  const rowOf = ({ id, address }: OpenWindow) => {
    if (!address) return null
    const a = address.kind === PopKind.Agent ? snapshot?.agents.find(x => x.id === address.id) : undefined
    const look = a ? lookOf(a) : STATE.ended
    const needs = a?.state === State.Needs && !a.isStopped ? ' · needs you' : ''
    const sub = address.kind === PopKind.Page ? 'Whole page' : a ? `${TAB_NAME[address.tab ?? PopTab.Terminal]}${needs}` : 'Ended'
    return (
      <button type="button" key={id} class="menu-opt" role="menuitem" onClick={pick(() => D().win.show(id))}>
        <span aria-hidden="true" class="windows-mark" style={{ color: address.kind === PopKind.Page ? 'var(--dim)' : look.color }}>
          {address.kind === PopKind.Page ? <Icon d={ICON[address.page]} size={14} width={2} /> : look.glyph}
        </span>
        <span class="menu-two">
          <span class="ellipsis">{address.kind === PopKind.Page ? pageName(address.page) : (a?.title ?? 'Session')}</span>
          <span class="sub ellipsis">{sub}</span>
        </span>
      </button>
    )
  }
  return (
    <span ref={box} class="windows-menu">
      <button type="button" class={`win-btn windows-btn${isOpen ? ' on' : ''}`} aria-haspopup="menu" aria-expanded={isOpen} aria-label={`${pops.length} open ${pops.length === 1 ? 'window' : 'windows'}`} title="Open windows" onClick={() => setOpen(o => !o)}>
        <Icon d={ICON.windows} size={15} />
        {pops.length}
      </button>
      {isOpen && (
        <div class="menu" role="menu" aria-label="Open windows">
          {pops.map(rowOf)}
          <span class="rule" />
          <button type="button" class="menu-opt" role="menuitem" onClick={pick(() => pops.forEach(w => D().win.closePopout(w.id)))}>
            Close all pop-outs
          </button>
        </div>
      )}
    </span>
  )
}
