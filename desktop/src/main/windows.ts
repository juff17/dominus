import type { BrowserWindow } from 'electron'
import type { Logger } from '../../../backend/core/log.ts'
import { type PopAddress, popAddress, popHash } from './popaddress.ts'

export const MOST_POPOUTS = 12
const FOCUS_MS = 400
const CHECK_MS = 25

export type OpenWindow = { id: number; address: PopAddress | null }
type Entry = { win: BrowserWindow; address: PopAddress | null; hash: string }
type Deps = {
  create: (hash?: string) => BrowserWindow
  onChange: (open: OpenWindow[]) => void
  onGone: (owner: number) => void
  log: Pick<Logger, 'info' | 'warn'>
}

export function windowList({ create, onChange, onGone, log }: Deps) {
  const entries = new Map<number, Entry>()
  const raising = new Map<string, Promise<void>>()

  const live = () => [...entries.values()].filter(e => !e.win.isDestroyed())
  const main = () => live().find(e => !e.address)?.win
  const list = (): OpenWindow[] => live().map(({ win, address }) => ({ id: win.id, address }))

  function add(address: PopAddress | null): void {
    const hash = address ? popHash(address) : ''
    const win = create(address ? hash : undefined)
    const { id } = win
    const owner = win.webContents.id
    entries.set(id, { win, address, hash })
    const gone = () => onGone(owner)
    win.webContents.on('did-start-loading', gone)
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

  async function raise({ win, hash }: Entry): Promise<void> {
    if (win.isMinimized()) win.restore()
    win.focus()
    if (await isSettled(win)) return
    log.info('window shown again to come forward', { id: win.id, address: hash })
    win.hide()
    win.show()
  }

  return {
    list,
    send(channel: string, ...args: unknown[]): void {
      for (const { win } of live()) tell(win, channel, ...args)
    },
    openMain(): void {
      const win = main()
      if (win?.isMinimized()) win.restore()
      if (win) win.focus()
      else add(null)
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
        const turn = raising.get(hash) ?? raise(open).finally(() => raising.delete(hash))
        raising.set(hash, turn)
        await turn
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
