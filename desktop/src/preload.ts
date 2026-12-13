import { contextBridge, ipcRenderer } from 'electron'

type Reply = { status: number; type: string; body: unknown }
type Event = { type: string; data: unknown }
type Notice = { kind: 'update'; version: string } | { kind: 'skew'; app: string; daemon: string } | { kind: 'plugin'; app: string; plugin: string }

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
  browser: {
    watch: (id: string, agentId: string): Promise<string> => ipcRenderer.invoke('browser:watch', id, agentId),
    input: (id: string, e: unknown): Promise<string> => ipcRenderer.invoke('browser:input', id, e),
    pick: (id: string, tab: string | null): Promise<string> => ipcRenderer.invoke('browser:pick', id, tab),
    close: (id: string) => ipcRenderer.send('browser:close', id),
    onEvent: (cb: (id: string, e: unknown) => void): (() => void) => {
      const fn = (_: unknown, id: string, e: unknown) => cb(id, e)
      ipcRenderer.on('browser:event', fn)
      return () => ipcRenderer.off('browser:event', fn)
    },
    onEnd: (cb: (id: string, why: string) => void): (() => void) => {
      const fn = (_: unknown, id: string, why: string) => cb(id, why)
      ipcRenderer.on('browser:end', fn)
      return () => ipcRenderer.off('browser:end', fn)
    },
  },
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    maximize: () => ipcRenderer.send('win:maximize'),
    close: () => ipcRenderer.send('win:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('win:isMaximized'),
    onMaximized: (cb: (isMaximized: boolean) => void): (() => void) => {
      const fn = (_: unknown, isMaximized: boolean) => cb(isMaximized)
      ipcRenderer.on('win:maximized', fn)
      return () => ipcRenderer.off('win:maximized', fn)
    },
  },
  clipboard: {
    write: (text: string) => ipcRenderer.send('clipboard:write', text),
  },
  app: {
    notice: (): Promise<Notice | null> => ipcRenderer.invoke('app:notice'),
    onNotice: (cb: (n: Notice) => void): (() => void) => {
      const fn = (_: unknown, n: Notice) => cb(n)
      ipcRenderer.on('app:notice', fn)
      return () => ipcRenderer.off('app:notice', fn)
    },
    update: (): Promise<number | null> => ipcRenderer.invoke('app:update'),
    restart: (): Promise<number | null> => ipcRenderer.invoke('app:restart'),
  },
  open: {
    path: (p: string): Promise<string> => ipcRenderer.invoke('open:path', p),
    url: (u: string): Promise<string> => ipcRenderer.invoke('open:url', u),
    editor: (p: string): Promise<string> => ipcRenderer.invoke('open:editor', p),
    file: (p: string, line: number): Promise<string> => ipcRenderer.invoke('open:file', p, line),
  },
}

export type Dominus = typeof dominus
contextBridge.exposeInMainWorld('dominus', dominus)
