import { useEffect, useState } from 'preact/hooks'
import type { Holder } from '../main/holds.ts'
import { type PopAddress, PopKind, PopTab } from '../main/popaddress.ts'
import type { OpenWindow } from '../main/windows.ts'
import { type Agent, D, State, call, enc, opened, popped } from './api.ts'
import type { Typer } from './screens/terminal.tsx'

type Desk = { me: number; open: OpenWindow[]; holders: Holder[] }
let desk: Desk = { me: 0, open: [], holders: [] }
const listeners = new Set<() => void>()
const mounts = new Map<string, Map<symbol, boolean>>()
const typers = new Map<string, Typer>()
export const shellOf = (agentId: string): string => `shell:${agentId}`
const drawnOn = (agentId: string, tab: PopTab): string | null => (tab === PopTab.Terminal ? agentId : tab === PopTab.Shell ? shellOf(agentId) : null)
let claims: string | null = popped?.kind === PopKind.Agent ? drawnOn(popped.id, popped.tab ?? PopTab.Terminal) : null

function set(next: Partial<Desk>): void {
  desk = { ...desk, ...next }
  for (const l of listeners) l()
}

function sync(agentId: string, isForced = false): void {
  const m = mounts.get(agentId)
  if (m?.size) D().terminals.take(agentId, isForced || [...m.values()].some(Boolean), isForced)
  else D().terminals.drop(agentId)
}

function hearHolders(holders: Holder[]): void {
  set({ holders })
  for (const [agentId, m] of mounts) {
    if (!m.size) continue
    const holder = holders.find(h => h.agentId === agentId)
    const isWaiting = !holder || (holder.win !== desk.me && !holder.isShown && [...m.values()].some(Boolean))
    if (isWaiting) sync(agentId)
  }
}

const TYPER_MS = 5000
async function typerOf(agentId: string): Promise<Typer> {
  const end = Date.now() + TYPER_MS
  while (Date.now() < end) {
    const type = typers.get(agentId)
    if (type) return type
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error('its terminal didn’t open')
}

async function typeHere(req: number, agentId: string, text: string, isSent: boolean): Promise<void> {
  try {
    const type = await typerOf(agentId)
    await type(text, { isSent })
    D().terminals.typed(req, '')
  } catch (err) {
    D().terminals.typed(req, err instanceof Error ? err.message : String(err))
  }
}

export function startWindows(): void {
  let isListed = false
  let isHeld = false
  D().win.onList(open => {
    isListed = true
    set({ open })
  })
  D().terminals.onHolders(holders => {
    isHeld = true
    hearHolders(holders)
  })
  D().terminals.onTypeHere((req, agentId, text, isSent) => void typeHere(req, agentId, text, isSent))
  void D().win.me().then(me => set({ me }))
  void D().win.list().then(open => !isListed && set({ open }))
  void D().terminals.holders().then(holders => !isHeld && hearHolders(holders))
}

export function useDesk(): Desk {
  const [, tick] = useState(0)
  useEffect(() => {
    const l = () => tick(n => n + 1)
    listeners.add(l)
    l()
    return () => {
      listeners.delete(l)
    }
  }, [])
  return desk
}

export type Hold = { isMine: boolean; elsewhere: OpenWindow | null }
export function useHold(agentId: string, isShown: boolean): Hold {
  const { me, holders, open } = useDesk()
  const [key] = useState(() => Symbol('terminal'))
  useEffect(() => {
    const m = mounts.get(agentId) ?? new Map<symbol, boolean>()
    mounts.set(agentId, m.set(key, isShown))
    sync(agentId, claims === agentId)
    if (claims === agentId) claims = null
    return () => {
      m.delete(key)
      sync(agentId)
    }
  }, [agentId])
  useEffect(() => {
    const m = mounts.get(agentId)
    if (!m || m.get(key) === isShown) return
    m.set(key, isShown)
    sync(agentId)
  }, [agentId, isShown])
  const win = holders.find(h => h.agentId === agentId)?.win
  return { isMine: me !== 0 && win === me, elsewhere: me !== 0 && win !== undefined && win !== me ? (open.find(w => w.id === win) ?? { id: win, address: null }) : null }
}

export const takeTerminal = (agentId: string): void => sync(agentId, true)
export function claimTab(agentId: string, tab: PopTab): void {
  const wanted = drawnOn(agentId, tab)
  if (wanted && mounts.get(wanted)?.size) sync(wanted, true)
  else claims = wanted
}
export function setTyper(agentId: string, type: Typer | null): void {
  if (type) typers.set(agentId, type)
  else typers.delete(agentId)
}
export const typerElsewhere =
  (agentId: string): Typer =>
  async (text, { isSent = true } = {}) => {
    const why = await D().terminals.type(agentId, text, isSent)
    if (why) throw new Error(why)
  }

export const popOut = (address: PopAddress): void => void D().win.popOut(address).then(opened)
export function popAgent(a: Pick<Agent, 'id' | 'state'>, tab: PopTab = PopTab.Terminal): void {
  if (a.state === State.Done) void call('POST', `/v1/agents/${enc(a.id)}/seen`)
  popOut({ kind: PopKind.Agent, id: a.id, tab })
}

type Clicks = { onClick: (e: MouseEvent) => void; onAuxClick: (e: MouseEvent) => void }
export const popClicks = (pop: (() => void) | null, run: () => void): Clicks => ({
  onClick: e => (pop && (e.ctrlKey || e.metaKey) ? pop() : run()),
  onAuxClick: e => {
    if (e.button === 1) pop?.()
  },
})
