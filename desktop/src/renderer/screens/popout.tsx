import { useEffect, useRef, useState } from 'preact/hooks'
import { PAGES } from '../../../../backend/settings/pages.ts'
import { type PopAddress, PopKind, PopTab, popHash } from '../../main/popaddress.ts'
import type { OpenWindow } from '../../main/windows.ts'
import { type Agent, D, Screen, State, pin, popped, useLive, useLiveNow, useNav } from '../api.ts'
import { useAdjust, useSync } from '../effects.ts'
import { type View, agentAt, viewOf } from '../agentids.ts'
import { STATE } from '../states.ts'
import { Ink } from '../parts.tsx'
import { Glyph, ICON, Icon } from '../icons.tsx'
import { Empty, useEscape } from '../ui.tsx'
import { closeWindow } from '../leavewindow.ts'
import { claimTab, popOut, takeTerminal, useDesk } from '../windows.ts'
import { Agentview } from './session.tsx'
import { tabAt, useAgentView } from '../agentpane.ts'
import { ToolSlot } from '../pagetools.tsx'
import { WinButtons } from './winbuttons.tsx'
import { Button, IconButton } from '../button.tsx'

type PopPage = Extract<PopAddress, { kind: typeof PopKind.Page }>['page']
const TAB_NAME: Record<PopTab, string> = { chat: 'Chat', terminal: 'Chat', shell: 'Shell', changes: 'Changes', diagrams: 'Diagrams' }
const pageName = (page: string): string => PAGES.find(p => p.id === page)?.label ?? page
const lookOf = (a: Agent) => (a.isStopped ? STATE.stopped : STATE[a.state])

export function PopButton({ onClick, name }: { onClick: () => void; name: string }) {
  return (
    <IconButton icon={ICON.popOut} label={`Open ${name} in its own window`} title="Open in its own window" onClick={onClick} />
  )
}

export function PopPageButton({ page }: { page: PopPage }) {
  if (popped) return null
  return <PopButton name={pageName(page)} onClick={() => popOut({ kind: PopKind.Page, page })} />
}

const goBack = (route: Parameters<ReturnType<typeof D>['win']['showMain']>[0]) => closeWindow(() => D().win.showMain(route))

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

export function PopSession({ id: firstId, first }: { id: string; first?: PopTab }) {
  const { snapshot } = useLive()
  const [id, setId] = useState(firstId)
  const [picked, setTab] = useState(first)
  const tab = tabAt(picked, useAgentView())
  const last = useRef<Agent | null>(null)
  const live = agentAt(snapshot?.agents ?? [], id)
  if (live) last.current = live
  const shown = live ?? (tab === PopTab.Shell ? last.current : null)
  const view = useRef<View | null>(null)
  if (shown) view.current = viewOf(view.current, shown)
  const known = live ?? last.current
  const title = useLiveNow(now => agentAt(now.snapshot?.agents ?? [], id)?.title) ?? last.current?.title ?? 'Session'
  const look = live ? lookOf(live) : known ? STATE.ended : null
  useTitle(`${title} · ${TAB_NAME[tab]}`)
  const moveTo = (agentId: string, next: PopTab) => {
    history.replaceState(null, '', `#${popHash({ kind: PopKind.Agent, id: agentId, tab: next })}`)
    D().win.at(next, agentId)
  }
  const onTab = (next: PopTab) => {
    claimTab(id, next)
    setTab(next)
    moveTo(id, next)
  }
  const idNow = useLiveNow(now => agentAt(now.snapshot?.agents ?? [], id)?.id)
  useSync(() => {
    if (!live || live.id === id) return null
    setId(live.id)
    pin({ agentId: live.id })
    moveTo(live.id, tab)
    return null
  }, [idNow])
  return (
    <>
      <PopBar
        glyph={
          <Ink aria-hidden="true" tone={look?.tone}>
            {look && <Glyph mark={look.glyph} />}
          </Ink>
        }
        title={title}
        back={() => goBack({ screen: Screen.Session, agentId: id, tab })}
      />
      <PopBody>
        {shown ? (
          <Agentview key={view.current?.key} a={shown} tab={picked} ended={!live} onTab={onTab} />
        ) : snapshot ? (
          <Empty>
            <span class="pop-msg">
              This agent has ended.
              <Button onClick={() => closeWindow()}>
                Close window
              </Button>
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
      <PopBar glyph={<Icon d={ICON[page]} size={15} color="var(--dim)" />} title={pageName(page)} back={() => goBack({ screen: route.screen, agentId: route.agentId, tab: route.tab, id: route.id, isPast: route.isPast })} />
      <ToolSlot />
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
      <span class="pop-acts">
        <Button icon={ICON.popOut} onClick={() => D().win.show(at.id)}>
          Show window
        </Button>
        <Button icon={ICON.back} onClick={() => (isOwn ? D().win.closePopout(at.id) : takeTerminal(agentId))}>
          {isOwn ? 'Bring it back' : 'Show it here'}
        </Button>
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
  useAdjust(() => {
    if (!pops.length) setOpen(false)
  }, [pops.length])
  if (!pops.length) return null
  const pick = (run: () => void) => () => {
    setOpen(false)
    run()
  }
  const rowOf = ({ id, address }: OpenWindow) => {
    if (!address) return null
    const a = address.kind === PopKind.Agent ? agentAt(snapshot?.agents ?? [], address.id) : undefined
    const look = a ? lookOf(a) : STATE.ended
    const needs = a?.state === State.Needs && !a.isStopped ? ' · needs you' : ''
    const sub = address.kind === PopKind.Page ? 'Whole page' : a ? `${TAB_NAME[address.tab ?? PopTab.Chat]}${needs}` : 'Ended'
    return (
      <button type="button" key={id} class="menu-opt" role="menuitem" onClick={pick(() => D().win.show(id))}>
        <Ink aria-hidden="true" class="windows-mark" tone={address.kind === PopKind.Page ? undefined : look.tone} color="var(--dim)">
          {address.kind === PopKind.Page ? <Icon d={ICON[address.page]} size={14} width={2} /> : <Glyph mark={look.glyph} />}
        </Ink>
        <span class="menu-two">
          <span class="ellipsis">{address.kind === PopKind.Page ? pageName(address.page) : (a?.title ?? 'Session')}</span>
          <span class="sub ellipsis">{sub}</span>
        </span>
      </button>
    )
  }
  return (
    <span ref={box} class="windows-menu">
      <Button size="small" icon={ICON.windows} aria-haspopup="menu" aria-expanded={isOpen} aria-label={`${pops.length} open ${pops.length === 1 ? 'window' : 'windows'}`} title="Open windows" onClick={() => setOpen(o => !o)}>
        {pops.length}
      </Button>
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
