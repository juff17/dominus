import { isRecord } from '../core/json.ts'
import { logger } from '../core/log.ts'
import type { Mux } from './mux.ts'

export const POLL_MS = 1000
const QUALITY = 70
const TEXT_MOST = 10_000
const KEY_MOST = 40

const log = logger('browser')

type Params = Record<string, unknown>

export type Tab = { id: string; url: string; title: string }
export type ViewEvent =
  | { type: 'state'; isRunning: boolean }
  | { type: 'tabs'; tabs: Tab[]; active: string | null; isFollowing: boolean }
  | { type: 'frame'; data: string; width: number; height: number }

export type Input =
  | { type: 'mouse'; action: 'down' | 'up' | 'move'; x: number; y: number; button: 'left' | 'middle' | 'right' | 'none'; clicks: number; modifiers: number }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { type: 'key'; action: 'down' | 'up'; key: string; code: string; text: string; keyCode: number; modifiers: number }
  | { type: 'text'; text: string }
  | { type: 'nav'; action: 'back' | 'forward' | 'reload' }

export type Sink = { send: (e: ViewEvent) => void; isBusy?: () => boolean }

export type Viewer = {
  add: (sink: Sink) => () => void
  started: () => void
  stopped: () => void
  input: (e: Input) => Promise<void>
  pick: (tabId: string | null) => void
  count: () => number
  tabs: () => { tabs: Tab[]; active: string | null; isFollowing: boolean }
}

const num = (v: unknown, lo: number, hi: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : null)
const short = (v: unknown, most: number): string | null => (typeof v === 'string' && v.length <= most ? v : null)
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | null => (list.includes(v as T) ? (v as T) : null)

export function inputOf(v: unknown): Input | null {
  if (!isRecord(v)) return null
  const mods = v.modifiers === undefined ? 0 : num(v.modifiers, 0, 15)
  if (mods === null) return null
  if (v.type === 'mouse') {
    const action = oneOf(v.action, ['down', 'up', 'move'] as const)
    const button = oneOf(v.button ?? 'left', ['left', 'middle', 'right', 'none'] as const)
    const x = num(v.x, -1e5, 1e5)
    const y = num(v.y, -1e5, 1e5)
    const clicks = v.clicks === undefined ? 1 : num(v.clicks, 0, 3)
    return action && button && x !== null && y !== null && clicks !== null ? { type: 'mouse', action, x, y, button, clicks, modifiers: mods } : null
  }
  if (v.type === 'wheel') {
    const [x, y, dx, dy] = [v.x, v.y, v.dx, v.dy].map(n => num(n, -1e5, 1e5))
    return x !== null && y !== null && dx !== null && dy !== null ? { type: 'wheel', x, y, dx, dy } : null
  }
  if (v.type === 'key') {
    const action = oneOf(v.action, ['down', 'up'] as const)
    const key = short(v.key, KEY_MOST)
    const code = short(v.code ?? '', KEY_MOST)
    const text = short(v.text ?? '', 4)
    const keyCode = v.keyCode === undefined ? 0 : num(v.keyCode, 0, 255)
    return action && key && code !== null && text !== null && keyCode !== null ? { type: 'key', action, key, code, text, keyCode, modifiers: mods } : null
  }
  if (v.type === 'text') {
    const text = short(v.text, TEXT_MOST)
    return text ? { type: 'text', text } : null
  }
  if (v.type === 'nav') {
    const action = oneOf(v.action, ['back', 'forward', 'reload'] as const)
    return action ? { type: 'nav', action } : null
  }
  return null
}

const MOUSE = { down: 'mousePressed', up: 'mouseReleased', move: 'mouseMoved' } as const
const BUTTONS = { none: 0, left: 1, right: 2, middle: 4 } as const

export function cdpOf(e: Input): [string, Params][] {
  if (e.type === 'mouse') {
    const pressed = e.action === 'down' || (e.action === 'move' && e.button !== 'none')
    return [['Input.dispatchMouseEvent', { type: MOUSE[e.action], x: e.x, y: e.y, button: e.button, buttons: pressed ? BUTTONS[e.button] : 0, clickCount: e.clicks, modifiers: e.modifiers }]]
  }
  if (e.type === 'wheel') return [['Input.dispatchMouseEvent', { type: 'mouseWheel', x: e.x, y: e.y, deltaX: e.dx, deltaY: e.dy }]]
  if (e.type === 'key') {
    const type = e.action === 'up' ? 'keyUp' : e.text ? 'keyDown' : 'rawKeyDown'
    return [['Input.dispatchKeyEvent', { type, key: e.key, code: e.code, text: e.text, unmodifiedText: e.text, windowsVirtualKeyCode: e.keyCode, modifiers: e.modifiers }]]
  }
  if (e.type === 'text') return [['Input.insertText', { text: e.text }]]
  return []
}

const pagesOf = (r: Params): Tab[] =>
  (Array.isArray(r.targetInfos) ? r.targetInfos : [])
    .filter(isRecord)
    .filter(t => t.type === 'page' && typeof t.targetId === 'string' && !String(t.url ?? '').startsWith('devtools://'))
    .map(t => ({ id: String(t.targetId), url: String(t.url ?? ''), title: String(t.title ?? '') }))

const sameTabs = (a: Tab[], b: Tab[]): boolean => a.length === b.length && a.every((t, i) => t.id === b[i].id && t.url === b[i].url && t.title === b[i].title)

export function viewer(mux: Mux, pollMs = POLL_MS): Viewer {
  const sinks = new Set<Sink>()
  let isRunning = false
  let tabs: Tab[] = []
  const seen = new Set<string>()
  let active: string | null = null
  let pinned: string | null = null
  let followed: string | null = null
  let session: string | null = null
  let lastFrame: ViewEvent | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let queue: Promise<void> = Promise.resolve()

  const broadcast = (e: ViewEvent) => {
    if (e.type === 'frame') lastFrame = e
    for (const s of sinks) if (e.type !== 'frame' || !s.isBusy?.()) s.send(e)
  }
  const tabsEvent = (): ViewEvent => ({ type: 'tabs', tabs, active, isFollowing: pinned === null })
  const serial = (fn: () => Promise<void>) => {
    queue = queue.then(fn).catch(err => log.debug('view step failed', { err }))
    return queue
  }
  const quiet = (method: string, params: Params, sid?: string) => mux.call(method, params, sid).catch(err => log.debug('view call failed', { cmd: [method], err }))

  const leave = async () => {
    const sid = session
    session = null
    lastFrame = null
    if (!sid) return
    await quiet('Page.stopScreencast', {}, sid)
    await quiet('Target.detachFromTarget', { sessionId: sid })
    mux.disown(sid)
  }
  const show = async (id: string | null) => {
    if (id === active && session) return
    await leave()
    active = id
    broadcast(tabsEvent())
    if (!id || !isRunning || !sinks.size) return
    const r = await mux.call('Target.attachToTarget', { targetId: id, flatten: true })
    const sid = typeof r.sessionId === 'string' ? r.sessionId : ''
    if (!sid) return
    if (active !== id) {
      await quiet('Target.detachFromTarget', { sessionId: sid })
      return
    }
    session = sid
    await mux.call('Page.enable', {}, sid)
    await mux.call('Page.startScreencast', { format: 'jpeg', quality: QUALITY, everyNthFrame: 1 }, sid)
  }
  const wanted = (): string | null => {
    const has = (id: string | null) => id !== null && tabs.some(t => t.id === id)
    if (has(pinned)) return pinned
    pinned = null
    const fresh = tabs.filter(t => !seen.has(t.id)).at(-1)
    for (const t of tabs) seen.add(t.id)
    if (fresh) return fresh.id
    if (has(followed)) return followed
    if (has(active)) return active
    return tabs.at(-1)?.id ?? null
  }
  const refresh = () =>
    serial(async () => {
      if (!isRunning || !sinks.size) return
      const now = pagesOf(await mux.call('Target.getTargets'))
      const changed = !sameTabs(now, tabs)
      tabs = now
      const id = wanted()
      if (id !== active || !session) await show(id)
      else if (changed) broadcast(tabsEvent())
    })
  const begin = () => {
    if (timer || !isRunning || !sinks.size) return
    void refresh()
    timer = setInterval(() => void refresh(), pollMs)
    timer.unref?.()
  }
  const end = () => {
    if (timer) clearInterval(timer)
    timer = null
    void serial(async () => {
      await leave()
      active = null
    })
  }

  mux.onEvent((method, params, sid) => {
    if (sid !== session) return
    if (method === 'Page.screencastFrame') {
      void quiet('Page.screencastFrameAck', { sessionId: params.sessionId }, sid)
      const meta = isRecord(params.metadata) ? params.metadata : {}
      if (typeof params.data === 'string') broadcast({ type: 'frame', data: params.data, width: Number(meta.deviceWidth) || 0, height: Number(meta.deviceHeight) || 0 })
    }
    if (method === 'Target.detachedFromTarget') {
      session = null
      void refresh()
    }
  })
  mux.onFollow(id => {
    if (followed === id) return
    followed = id
    if (pinned === null && id !== active && sinks.size) void serial(() => show(id))
  })

  return {
    add: sink => {
      sinks.add(sink)
      sink.send({ type: 'state', isRunning })
      sink.send(tabsEvent())
      if (lastFrame) sink.send(lastFrame)
      begin()
      return () => {
        if (!sinks.delete(sink) || sinks.size) return
        end()
      }
    },
    started: () => {
      isRunning = true
      broadcast({ type: 'state', isRunning })
      begin()
    },
    stopped: () => {
      isRunning = false
      if (timer) clearInterval(timer)
      timer = null
      session = null
      active = null
      lastFrame = null
      tabs = []
      seen.clear()
      broadcast({ type: 'state', isRunning })
      broadcast(tabsEvent())
    },
    input: async e => {
      const sid = session
      if (!sid) return
      if (e.type === 'nav') {
        if (e.action === 'reload') return void (await mux.call('Page.reload', {}, sid))
        const h = await mux.call('Page.getNavigationHistory', {}, sid)
        const entries = Array.isArray(h.entries) ? h.entries.filter(isRecord) : []
        const at = (typeof h.currentIndex === 'number' ? h.currentIndex : 0) + (e.action === 'back' ? -1 : 1)
        const to = entries[at]
        if (to && typeof to.id === 'number') await mux.call('Page.navigateToHistoryEntry', { entryId: to.id }, sid)
        return
      }
      for (const [method, params] of cdpOf(e)) await mux.call(method, params, sid)
    },
    pick: id => {
      pinned = id
      if (id === null) {
        void refresh()
        return
      }
      void serial(() => show(id))
    },
    count: () => sinks.size,
    tabs: () => ({ tabs, active, isFollowing: pinned === null }),
  }
}
