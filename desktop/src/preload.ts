import { contextBridge, ipcRenderer } from 'electron'
import type { Notices } from './main/notices.ts'
import type { Holder } from './main/holds.ts'
import type { MainRoute, PopAddress, PopTab } from './main/popaddress.ts'
import type { ReleaseNotes } from './main/releasenotes.ts'
import type { OpenWindow } from './main/windows.ts'

type Reply = { status: number; type: string; body: unknown }
type Event = { type: string; data: unknown }

const dominus = {
  call: (method: string, path: string, body?: unknown, key?: string): Promise<Reply> => ipcRenderer.invoke('api:call', method, path, body, key),
  upload: (path: string, bytes: Uint8Array, type: string): Promise<Reply> => ipcRenderer.invoke('api:upload', path, bytes, type),
  onEvent: (cb: (e: Event) => void): (() => void) => {
    const fn = (_: unknown, e: Event) => cb(e)
    ipcRenderer.on('api:event', fn)
    return () => ipcRenderer.off('api:event', fn)
  },
  pty: {
    open: (id: string, argv: string[], cwd: string, cols: number, rows: number): Promise<void> => ipcRenderer.invoke('pty:open', id, argv, cwd, cols, rows),
    write: (id: string, data: string) => ipcRenderer.send('pty:write', id, data),
    resize: (id: string, cols: number, rows: number) => ipcRenderer.send('pty:resize', id, cols, rows),
    close: (id: string) => ipcRenderer.send('pty:close', id),
    onData: (cb: (id: string, text: string) => void): (() => void) => {
      const fn = (_: unknown, id: string, text: string) => cb(id, text)
      ipcRenderer.on('pty:data', fn)
      return () => ipcRenderer.off('pty:data', fn)
    },
    onExit: (cb: (id: string, code: number | null) => void): (() => void) => {
      const fn = (_: unknown, id: string, code: number | null) => cb(id, code)
      ipcRenderer.on('pty:exit', fn)
      return () => ipcRenderer.off('pty:exit', fn)
    },
  },
  logs: {
    open: (id: string, place: string) => ipcRenderer.send('logs:open', id, place),
    close: (id: string) => ipcRenderer.send('logs:close', id),
    onEvent: (cb: (id: string, e: Event) => void): (() => void) => {
      const fn = (_: unknown, id: string, e: Event) => cb(id, e)
      ipcRenderer.on('logs:event', fn)
      return () => ipcRenderer.off('logs:event', fn)
    },
  },
  state: {
    unread: (status: number) => ipcRenderer.send('state:unread', status),
    differed: (seq: number, parts: readonly string[]) => ipcRenderer.send('state:differed', seq, parts),
  },
  diagrams: {
    notReady: (err: string) => ipcRenderer.send('diagrams:notReady', err),
  },
  browser: {
    open: (agentId: string) => ipcRenderer.send('browser:open', agentId),
    close: (agentId: string) => ipcRenderer.send('browser:close', agentId),
    onEvent: (cb: (agentId: string, e: Event) => void): (() => void) => {
      const fn = (_: unknown, agentId: string, e: Event) => cb(agentId, e)
      ipcRenderer.on('browser:event', fn)
      return () => ipcRenderer.off('browser:event', fn)
    },
  },
  hub: {
    widgetFailed: (type: string, id: string, err: string, stack: string) => ipcRenderer.send('hub:widgetFailed', type, id, err, stack),
  },
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    maximize: () => ipcRenderer.send('win:maximize'),
    close: () => ipcRenderer.send('win:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('win:isMaximized'),
    popOut: (address: PopAddress): Promise<string> => ipcRenderer.invoke('win:popOut', address),
    list: (): Promise<OpenWindow[]> => ipcRenderer.invoke('win:list'),
    onList: (cb: (open: OpenWindow[]) => void): (() => void) => {
      const fn = (_: unknown, open: OpenWindow[]) => cb(open)
      ipcRenderer.on('win:list', fn)
      return () => ipcRenderer.off('win:list', fn)
    },
    me: (): Promise<number> => ipcRenderer.invoke('win:me'),
    show: (id: number) => ipcRenderer.send('win:show', id),
    closePopout: (id: number) => ipcRenderer.send('win:closePopout', id),
    showMain: (route?: MainRoute) => ipcRenderer.send('win:showMain', route),
    at: (tab: PopTab) => ipcRenderer.send('win:at', tab),
    onGo: (cb: (route: MainRoute) => void): (() => void) => {
      const fn = (_: unknown, route: MainRoute) => cb(route)
      ipcRenderer.on('win:go', fn)
      return () => ipcRenderer.off('win:go', fn)
    },
    onMaximized: (cb: (isMaximized: boolean) => void): (() => void) => {
      const fn = (_: unknown, isMaximized: boolean) => cb(isMaximized)
      ipcRenderer.on('win:maximized', fn)
      return () => ipcRenderer.off('win:maximized', fn)
    },
  },
  terminals: {
    holders: (): Promise<Holder[]> => ipcRenderer.invoke('terminals:holders'),
    take: (agentId: string, isShown: boolean, isForced: boolean) => ipcRenderer.send('terminals:take', agentId, isShown, isForced),
    drop: (agentId: string) => ipcRenderer.send('terminals:drop', agentId),
    type: (agentId: string, text: string, isSent: boolean): Promise<string> => ipcRenderer.invoke('terminals:type', agentId, text, isSent),
    typed: (req: number, why: string) => ipcRenderer.send('terminals:typed', req, why),
    onHolders: (cb: (holders: Holder[]) => void): (() => void) => {
      const fn = (_: unknown, holders: Holder[]) => cb(holders)
      ipcRenderer.on('terminals:holders', fn)
      return () => ipcRenderer.off('terminals:holders', fn)
    },
    onTypeHere: (cb: (req: number, agentId: string, text: string, isSent: boolean) => void): (() => void) => {
      const fn = (_: unknown, req: number, agentId: string, text: string, isSent: boolean) => cb(req, agentId, text, isSent)
      ipcRenderer.on('terminals:typeHere', fn)
      return () => ipcRenderer.off('terminals:typeHere', fn)
    },
  },
  clipboard: {
    write: (text: string) => ipcRenderer.send('clipboard:write', text),
    image: (png: Uint8Array): Promise<string> => ipcRenderer.invoke('clipboard:image', png),
  },
  app: {
    notices: (): Promise<Notices> => ipcRenderer.invoke('app:notices'),
    onNotices: (cb: (n: Notices) => void): (() => void) => {
      const fn = (_: unknown, n: Notices) => cb(n)
      ipcRenderer.on('app:notices', fn)
      return () => ipcRenderer.off('app:notices', fn)
    },
    dismissUpdate: () => ipcRenderer.send('app:dismissUpdate'),
    releaseNotes: (): Promise<ReleaseNotes | null> => ipcRenderer.invoke('app:releaseNotes'),
    update: (): Promise<number | null> => ipcRenderer.invoke('app:update'),
    restart: (): Promise<number | null> => ipcRenderer.invoke('app:restart'),
  },
  open: {
    path: (p: string): Promise<string> => ipcRenderer.invoke('open:path', p),
    reveal: (p: string): Promise<string> => ipcRenderer.invoke('open:reveal', p),
    url: (u: string): Promise<string> => ipcRenderer.invoke('open:url', u),
    editor: (p: string): Promise<string> => ipcRenderer.invoke('open:editor', p),
    file: (p: string, line: number): Promise<string> => ipcRenderer.invoke('open:file', p, line),
  },
}

export type Dominus = typeof dominus
contextBridge.exposeInMainWorld('dominus', dominus)
