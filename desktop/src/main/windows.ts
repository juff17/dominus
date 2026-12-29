import type { BrowserWindow } from 'electron'
import type { Logger } from '../../../backend/core/log.ts'
import { type MainRoute, type PopAddress, PopKind, mainRoute, popAddress, popHash, routeHash } from './popaddress.ts'

export const MOST_POPOUTS = 12
const FOCUS_MS = 400
const CHECK_MS = 25

export type OpenWindow = { id: number; address: PopAddress | null }
type Entry = { win: BrowserWindow; address: PopAddress | null; hash: string }
type Deps = {
  create: (o: { hash?: string; isPopout: boolean }) => BrowserWindow
  onChange: (open: OpenWindow[]) => void
  onGone: (owner: number, id: number) => void
  onMainOpened: () => void
  log: Pick<Logger, 'info' | 'warn'>
}

export function windowList({ create, onChange, onGone, onMainOpened, log }: Deps) {
  const entries = new Map<number, Entry>()
  const raising = new Map<number, Promise<void>>()

  const live = () => [...entries.values()].filter(e => !e.win.isDestroyed())
  const main = () => live().find(e => !e.address)
  const list = (): OpenWindow[] => live().map(({ win, address }) => ({ id: win.id, address }))

  function add(address: PopAddress | null, route?: MainRoute): void {
    const hash = address ? popHash(address) : ''
    const win = create({ isPopout: address !== null, hash: address ? hash : route && routeHash(route) })
    const { id } = win
    const owner = win.webContents.id
    entries.set(id, { win, address, hash })
    const gone = () => onGone(owner, id)
    win.webContents.on('did-start-navigation', e => {
      if (e.isMainFrame && !e.isSameDocument) gone()
    })
    win.webContents.on('render-process-gone', gone)
    win.on('maximize', () => tell(win, 'win:maximized', true))
    win.on('unmaximize', () => tell(win, 'win:maximized', false))
    win.on('closed', () => {
      entries.delete(id)
      gone()
      log.info('window closed', { id, address: hash })
      onChange(list())
    })
    log.info('window opened', { id, address: hash })
    onChange(list())
    if (!address) onMainOpened()
  }

  function tell(win: BrowserWindow, channel: string, ...args: unknown[]): void {
    if (!win.isDestroyed()) win.webContents.send(channel, ...args)
  }

  async function isSettled(win: BrowserWindow): Promise<boolean> {
    const end = Date.now() + FOCUS_MS
    while (!win.isDestroyed()) {
      if (win.isFocused()) return true
      if (Date.now() >= end) return false
      await new Promise(r => setTimeout(r, CHECK_MS))
    }
    return true
  }

  function raise(e: Entry): Promise<void> {
    const { id } = e.win
    const turn = raising.get(id) ?? comeForward(e).finally(() => raising.delete(id))
    raising.set(id, turn)
    return turn
  }

  async function comeForward({ win, hash }: Entry): Promise<void> {
    if (win.isMinimized()) win.restore()
    win.focus()
    if (await isSettled(win)) return
    log.info('window shown again to come forward', { id: win.id, address: hash })
    showAgain(win)
  }

  function showAgain(win: BrowserWindow): void {
    win.hide()
    win.show()
  }

  return {
    list,
    send(channel: string, ...args: unknown[]): void {
      for (const { win } of live()) tell(win, channel, ...args)
    },
    async openMain(raw?: unknown): Promise<void> {
      const route = mainRoute(raw) ?? undefined
      const open = main()
      if (!open) return add(null, route)
      if (route) tell(open.win, 'win:go', route)
      await raise(open)
    },
    bringMain(): void {
      const open = main()
      if (!open) {
        add(null)
        return
      }
      const { win } = open
      if (win.isFocused()) return
      if (win.isMinimized()) win.restore()
      log.info('window brought to this desktop', { id: win.id })
      showAgain(win)
    },
    async show(id: unknown): Promise<void> {
      const open = live().find(e => e.win.id === id)
      if (open) await raise(open)
    },
    closePopout(id: unknown): void {
      const open = live().find(e => e.win.id === id)
      if (open?.address) open.win.close()
    },
    moveTo(id: number, tab: unknown): void {
      const open = entries.get(id)
      if (open?.address?.kind !== PopKind.Agent) return
      const address = popAddress({ kind: PopKind.Agent, id: open.address.id, tab })
      if (!address) return
      open.address = address
      open.hash = popHash(address)
      onChange(list())
    },
    async openPopout(raw: unknown): Promise<string> {
      const address = popAddress(raw)
      if (!address) {
        log.warn('window refused', { err: 'unknown address' })
        return 'That can’t open in its own window.'
      }
      const hash = popHash(address)
      const open = live().find(e => e.hash === hash)
      if (open) {
        await raise(open)
        return ''
      }
      if (live().filter(e => e.address).length >= MOST_POPOUTS) {
        log.warn('window refused', { err: 'too many windows', address: hash })
        return `${MOST_POPOUTS} windows are open already. Close one first.`
      }
      add(address)
      return ''
    },
  }
}
