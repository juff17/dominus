import type { BrowserWindow } from 'electron'
import type { Logger } from '../../../backend/core/log.ts'
import { type MainRoute, type PopAddress, PopKind, mainRoute, popAddress, popHash, routeHash } from './popaddress.ts'

export const MOST_POPOUTS = 12
export const CRASHED_AGAIN_MS = 60_000
export const ANSWER_MS = 3000
const FOCUS_MS = 400
const CHECK_MS = 25

export type OpenWindow = { id: number; address: PopAddress | null }
type Entry = { win: BrowserWindow; address: PopAddress | null; hash: string; isUnsaved: boolean }
type Deps = {
  create: (o: { hash?: string; isPopout: boolean }) => BrowserWindow
  onChange: (open: OpenWindow[]) => void
  onGone: (owner: number, id: number) => void
  onMainOpened: () => void
  log: Pick<Logger, 'info' | 'warn' | 'error'>
}

export function windowList({ create, onChange, onGone, onMainOpened, log }: Deps) {
  const entries = new Map<number, Entry>()
  const raising = new Map<number, Promise<void>>()
  const asked = new Map<number, ReturnType<typeof setTimeout>>()
  let isQuitting = false

  const live = () => [...entries.values()].filter(e => !e.win.isDestroyed())
  const main = () => live().find(e => !e.address)
  const list = (): OpenWindow[] => live().map(({ win, address }) => ({ id: win.id, address }))

  function markUnsaved(id: number, isUnsaved: boolean): void {
    clearTimeout(asked.get(id))
    asked.delete(id)
    const open = entries.get(id)
    if (open) open.isUnsaved = isUnsaved
  }

  function askToClose(e: Entry): void {
    const { id } = e.win
    clearTimeout(asked.get(id))
    asked.set(
      id,
      setTimeout(() => {
        asked.delete(id)
        if (e.win.isDestroyed()) return
        log.warn('window closed without an answer', { id, address: e.hash })
        e.win.destroy()
      }, ANSWER_MS),
    )
    tell(e.win, 'win:leave')
    void raise(e)
  }

  function add(address: PopAddress | null, route?: MainRoute): void {
    const hash = address ? popHash(address) : ''
    const win = create({ isPopout: address !== null, hash: address ? hash : route && routeHash(route) })
    const { id } = win
    const owner = win.webContents.id
    entries.set(id, { win, address, hash, isUnsaved: false })
    const gone = () => {
      markUnsaved(id, false)
      onGone(owner, id)
    }
    let crashedAt = Number.NEGATIVE_INFINITY
    win.webContents.on('did-start-navigation', e => {
      if (e.isMainFrame && !e.isSameDocument) gone()
    })
    win.webContents.on('render-process-gone', (_e, { reason, exitCode }) => {
      gone()
      if (reason === 'clean-exit') return
      const isAgain = Math.abs(Date.now() - crashedAt) < CRASHED_AGAIN_MS
      crashedAt = Date.now()
      setImmediate(() => {
        if (win.isDestroyed()) return
        log.error('window crashed', { id, address: entries.get(id)?.hash ?? hash, err: reason, exit: exitCode, isClosed: isAgain })
        if (isAgain) win.destroy()
        else win.webContents.reload()
      })
    })
    win.on('close', e => {
      const open = entries.get(id)
      if (isQuitting || !open?.isUnsaved) return
      e.preventDefault()
      askToClose(open)
    })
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
    const end = performance.now() + FOCUS_MS
    while (!win.isDestroyed()) {
      if (win.isFocused()) return true
      if (performance.now() >= end) return false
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
    markUnsaved,
    hasUnsavedBeside: (id: number): boolean => live().some(e => e.win.id !== id && e.isUnsaved),
    quit(): void {
      isQuitting = true
    },
    leave(id: number): void {
      markUnsaved(id, false)
      live().find(e => e.win.id === id)?.win.close()
    },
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
    moveTo(id: number, tab: unknown, agentId?: unknown): void {
      const open = entries.get(id)
      if (open?.address?.kind !== PopKind.Agent) return
      const address = popAddress({ kind: PopKind.Agent, id: agentId ?? open.address.id, tab })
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
